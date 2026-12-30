import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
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

// A dotted label is for display only. Always send the live numeric revision
// on revise, consume and ack, including when discussing an older snapshot.
export function displayRevision(item) {
  if (item.revision_label === undefined) return {};
  const label = item.revision_label;
  requireValue(typeof label === 'string' && label.length <= 512 && /^[1-9]\d*(?:\.[1-9]\d*)*$/.test(label),
    'INVALID_REVISION_LABEL');
  return {revision_label:label};
}

export function clarificationSource(item) {
  const source = item.clarification_source;
  if (source === undefined) return {};
  exact(source, ['revision','label','question']);
  requireValue(Number.isSafeInteger(source.revision) && source.revision > 0 && source.revision <= item.revision &&
    source.label !== undefined, 'INVALID_BRANCH_SOURCE');
  displayRevision({revision_label:source.label});
  // Return only the same reviewed fields accepted for a question. Older
  // questions may legitimately predate required confidence estimates.
  return {clarification_source:{revision:source.revision, label:source.label, question:canonicalQuestion(source.question)}};
}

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

// A preview is attached only by an explicit CLI flag. Neither a question
// nor a server reply can supply paths to read from the waiting device.
function previewPin(id, revision, option, bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const uuidBytes = Buffer.from(hash(['pcp.approval.html.v1',id,revision,option,sha256]),'hex').subarray(0,16);
  uuidBytes[6] = (uuidBytes[6]&15)|128;
  uuidBytes[8] = (uuidBytes[8]&63)|128;
  const hex = uuidBytes.toString('hex');
  const asset_id = [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  return {asset_id, version:1, sha256};
}

async function readPage(directory, name) {
  const path = join(directory,name);
  let file;
  try {
    const prior = await lstat(path,{bigint:true});
    requireValue(prior.isFile() && prior.nlink===1n && (await realpath(path))===path,'EXPECTED_LOCAL_HTML_FILE');
    file = await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat({bigint:true});
    requireValue(stat.dev===prior.dev && stat.ino===prior.ino && stat.size===prior.size &&
      stat.nlink===1n && stat.isFile(),'PREVIEW_FILE_CHANGED');
    requireValue(stat.size>0n && stat.size<=16384n,'PREVIEW_SIZE_LIMIT');
    const bytes = Buffer.alloc(16385);
    const {bytesRead} = await file.read(bytes);
    const after = await file.stat({bigint:true});
    requireValue(BigInt(bytesRead)===stat.size && after.mtimeNs===stat.mtimeNs &&
      after.ctimeNs===stat.ctimeNs && after.size===stat.size,'PREVIEW_FILE_CHANGED');
    const html = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,bytesRead));
    requireValue(html.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(html),'EXPECTED_HTML_TEXT');
    requireValue(redactApproval(html)===html,'REDACT_PREVIEW_BEFORE_SENDING');
    return html;
  } catch (error) {
    if (error instanceof ApprovalError) throw error;
    throw new ApprovalError('EXPECTED_LOCAL_HTML_FILE');
  } finally {
    await file?.close();
  }
}

async function withPreviews(inputPath, request, specs) {
  if (!specs?.length) return request;
  requireValue(specs.length<=request.question.options.length,'INVALID_PREVIEW_OPTION');
  const directory = await realpath(dirname(resolve(inputPath)));
  const previews = [];
  let total = 0;
  for (const spec of specs) {
    const match = /^([a-zA-Z0-9_-]{1,64})=([a-zA-Z0-9][a-zA-Z0-9._ -]{0,89}\.html)$/i.exec(spec);
    requireValue(match && !match[2].includes('..') && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i.test(match[2]),
      'EXPECTED_OPTION_AND_HTML_FILENAME');
    const [,option_id,name] = match;
    const option = request.question.options.find(o=>o.id===option_id);
    requireValue(option && !option.demo,'INVALID_PREVIEW_OPTION');
    const html = await readPage(directory,name);
    total += Buffer.byteLength(html);
    requireValue(total<=40960,'PREVIEW_TOTAL_SIZE_LIMIT');
    option.demo = previewPin(request.id,(request.revision ?? 0)+1,option_id,html);
    previews.push({option_id,html});
  }
  previews.sort((a,b)=>a.option_id<b.option_id?-1:a.option_id>b.option_id?1:0);
  const full = {...request,previews};
  requireValue(Buffer.byteLength(JSON.stringify(full))<=maxBytes,'REQUEST_TOO_LARGE');
  return full;
}

export async function command(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { file: { type: 'string' }, preview: {type:'string',multiple:true}, id: { type: 'string' }, revision: { type: 'string' } } });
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
  requireValue((keys === 'file' || keys === 'file,preview') && values.file, 'EXPECTED_INPUT_FILE');
  const input = await readInput(values.file);
  const create = action === 'wait';
  exact(input, create ? ['id', 'question', 'expires_at', 'source_id', 'source_revision'] : ['id', 'revision', 'question', 'response']);
  requireValue(uuid(input.id), 'EXPECTED_REQUEST_UUID');
  const base = { id: input.id.toLowerCase(), question: question(input.question) };
  if (create) {
    requireValue(typeof input.expires_at === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(input.expires_at) &&
      Number.isFinite(Date.parse(input.expires_at)), 'EXPECTED_ISO_EXPIRY');
    const request = { ...base, action: 'create', expires_at: new Date(input.expires_at).toISOString() };
    if (input.source_id === undefined && input.source_revision === undefined) return withPreviews(values.file,request,values.preview);
    requireValue(uuid(input.source_id) && input.source_id.toLowerCase() !== base.id &&
      Number.isSafeInteger(input.source_revision) && input.source_revision > 0 &&
      input.source_revision <= 32, 'INVALID_BRANCH_SOURCE');
    return withPreviews(values.file,{
      ...request, source_id: input.source_id.toLowerCase(), source_revision: input.source_revision,
    },values.preview);
  }
  requireValue(Number.isSafeInteger(input.revision) && input.revision > 0, 'EXPECTED_POSITIVE_REVISION');
  return withPreviews(values.file,{ ...base, action, revision: input.revision, response: text(input.response, 2000) },values.preview);
}
