import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { redactSecrets } from './redact.mjs';

export const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const maxBytes = 64 * 1024;

export class ApprovalError extends Error {
  constructor(code) {
    super('Local decision required: PCP Approval / waiting adapter - ' + code);
    this.code = code;
  }
}
export function requireValue(condition, code) {
  if (!condition) throw new ApprovalError(code);
}

function exact(value, fields) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => fields.includes(k)), 'UNEXPECTED_FIELDS');
}

// The shared transcript scanner predates PCP's single-use browser tickets.
export function redactApproval(value) {
  return redactSecrets(value).text.replace(/\b(?:pcpb_)?[a-f0-9]{64}\b/gi, '<REDACTED:possible_ticket>');
}

function text(value, limit) {
  requireValue(typeof value === 'string' && value.trim() && value.trim().length <= limit, 'INVALID_TEXT');
  requireValue(redactApproval(value) === value, 'REDACT_QUESTION_BEFORE_SENDING');
  return value.trim();
}

function pinnedDemo(value) {
  exact(value, ['asset_id', 'version', 'sha256']);
  requireValue(uuid(value.asset_id) && Number.isInteger(value.version) && value.version >= 1 && value.version <= 1024 &&
    typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.sha256), 'INVALID_DEMO_REFERENCE');
  return {asset_id: value.asset_id.toLowerCase(), version: value.version, sha256: value.sha256};
}

// Reconstruct only approved fields in a stable order. The journal stores a
// digest so reordered JSON keys from PostgreSQL do not change the fingerprint.
function canonicalQuestion(q) {
  exact(q, ['title', 'where', 'why', 'how', 'context', 'impact', 'urgency', 'options', 'recommended_id', 'evidence']);
  requireValue(['normal', 'destructive', 'security'].includes(q.impact) &&
    ['normal', 'urgent'].includes(q.urgency), 'INVALID_IMPACT_OR_URGENCY');
  requireValue(Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= 12, 'INVALID_OPTION_COUNT');
  const ids = new Set();
  const options = q.options.map(o => {
    exact(o, ['id', 'label', 'advantage', 'drawback', 'confidence', 'demo']);
    requireValue(typeof o.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(o.id) &&
      !ids.has(o.id) && redactApproval(o.id) === o.id, 'INVALID_OPTION_ID');
    ids.add(o.id);
    requireValue(o.confidence == null || Number.isFinite(o.confidence), 'INVALID_CONFIDENCE');
    return { id: o.id, label: text(o.label, 180), advantage: text(o.advantage, 600),
      drawback: text(o.drawback, 600), confidence: o.confidence ?? null,
      ...(o.demo === undefined ? {} : {demo: pinnedDemo(o.demo)}) };
  });
  requireValue(q.recommended_id == null || ids.has(q.recommended_id), 'UNKNOWN_RECOMMENDATION');
  requireValue(q.evidence === undefined || (Array.isArray(q.evidence) && q.evidence.length <= 10), 'INVALID_EVIDENCE');
  return { title: text(q.title, 200), where: text(q.where, 500), why: text(q.why, 2000),
    how: text(q.how, 2000), context: text(q.context, 2000), impact: q.impact, urgency: q.urgency,
    evidence: (q.evidence ?? []).map(ref => text(ref, 300)), options, recommended_id: q.recommended_id ?? null };
}

// Older journals include nulls for unscored options. Accept that representation
// only when checking the original fingerprint of a reply.
export const replyQuestionHash = q => hash(canonicalQuestion(q));

export function question(q) {
  const parsed = canonicalQuestion(q);
  let total = 0;
  for (const { confidence } of parsed.options) {
    requireValue(confidence !== null, 'MODEL_CONFIDENCE_REQUIRED');
    requireValue(confidence >= 0 && confidence <= 1, 'INVALID_CONFIDENCE');
    total += confidence;
  }
  // Keep rounding tolerance identical to the Approval component's entropy score.
  requireValue(Math.abs(total - 1) <= 0.0010000001, 'CONFIDENCE_SUM_MUST_BE_ONE');
  return parsed;
}

async function readInput(path) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    requireValue(stat.isFile() && stat.size <= maxBytes, 'EXPECTED_SMALL_JSON_FILE');
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes);
    requireValue(bytesRead === stat.size, 'INPUT_FILE_CHANGED');
    return JSON.parse(bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, ''));
  } finally {
    await file.close();
  }
}

export async function command(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { file: { type: 'string' }, id: { type: 'string' }, revision: { type: 'string' } } });
  const [action] = positionals;
  requireValue(positionals.length === 1 && ['wait', 'revise', 'cancel'].includes(action), 'EXPECTED_WAIT_REVISE_OR_CANCEL');
  const keys = Object.keys(values).sort().join(',');
  if (action === 'cancel' || (action === 'wait' && keys === 'id')) {
    requireValue(uuid(values.id), 'EXPECTED_REQUEST_UUID');
    const id = values.id.toLowerCase();
    if (action === 'wait') return { action, id };
    requireValue(keys === 'id,revision' && /^[1-9]\d*$/.test(values.revision) &&
      Number.isSafeInteger(Number(values.revision)), 'EXPECTED_ID_AND_REVISION');
    return { action, id, revision: Number(values.revision) };
  }
  requireValue(keys === 'file' && values.file, 'EXPECTED_INPUT_FILE');
  const input = await readInput(values.file);
  const create = action === 'wait';
  exact(input, create ? ['id', 'question', 'expires_at'] : ['id', 'revision', 'question', 'response']);
  requireValue(uuid(input.id), 'EXPECTED_REQUEST_UUID');
  const base = { id: input.id.toLowerCase(), question: question(input.question) };
  if (create) {
    requireValue(typeof input.expires_at === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(input.expires_at) &&
      Number.isFinite(Date.parse(input.expires_at)), 'EXPECTED_ISO_EXPIRY');
    return { ...base, action: 'create', expires_at: new Date(input.expires_at).toISOString() };
  }
  requireValue(Number.isSafeInteger(input.revision) && input.revision > 0, 'EXPECTED_POSITIVE_REVISION');
  return { ...base, action, revision: input.revision, response: text(input.response, 2000) };
}
