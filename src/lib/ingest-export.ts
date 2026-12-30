/**
 * Pure builders that turn already-recorded session data into PCP fallback JSON
 * for the admin Import/Export panel. Used by the UI and unit tests.
 *
 * - Strict export reproduces stored message text exactly (it may contain secrets
 *   if the stored session does — the UI warns about this).
 * - Wild export runs a conservative redaction pass and records what was redacted.
 *
 * Transport credentials are never added to the export. A pasted token
 * can still occur in stored text and must be handled like any other secret.
 */

import type { TranscriptMessage } from './agent-markdown';
import { INGEST_SCHEMA_VERSION, type INGEST_MODES } from './agent-schema';
import type { NormalizedCompact } from './ingest';

interface ExportModel {
  provider?: string | null;
  base_model?: string | null;
}

export interface ExportMessage extends TranscriptMessage, ExportModel {
  BaseModel?: string | null;
  observed_at?: string | null;
  observedAt?: string | null;
}

export type ExportCompaction = Omit<NormalizedCompact, 'metadata' | keyof ExportModel> & ExportModel;

// High-precision secret patterns. Each replaces only the sensitive value with a
// placeholder and reports the kind of redaction (never the value).
const SECRET_PATTERNS: Array<{ kind: string; re: RegExp; replace: (m: string, ...g: string[]) => string }> = [
  { kind: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: () => 'Bearer <REDACTED>' },
  { kind: 'pcp_token', re: /pcp(?:[bcims]|_cgpt)_[0-9a-f]{16,}/gi, replace: () => '<REDACTED>' },
  { kind: 'postgres_url', re: /\b(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, replace: (_m, a, b) => `${a}<REDACTED>${b}` },
  { kind: 'private_key', re: /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/g, replace: () => '<REDACTED:private_key>' },
  { kind: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => '<REDACTED>' },
  { kind: 'labeled_secret', re: /\b(api[_-]?key|secret|token|password|passwd|pwd)("?\s*[:=]\s*"?)([^\s"',]{6,})/gi, replace: (_m, label, sep) => `${label}${sep}<REDACTED>` },
];

export interface RedactionResult {
  text: string;
  redactions: string[];
}

/** Conservatively replace common secret shapes with placeholders. */
export function redactSecrets(input: string): RedactionResult {
  let text = input;
  const redactions: string[] = [];
  for (const { kind, re, replace } of SECRET_PATTERNS) {
    text = text.replace(re, (...args) => {
      redactions.push(kind);
      // The matched string is the first arg; cast the variadic for the replacer.
      return (replace as (...a: unknown[]) => string)(...args);
    });
  }
  return { text, redactions };
}

const observedOf = (m: ExportMessage) => m.observed_at ?? m.observedAt ?? null;
const modelOf = (m: ExportMessage) => m.base_model ?? m.BaseModel ?? 'unknown';

export interface IngestExportOptions {
  sessionId: string;
  mode: keyof typeof INGEST_MODES;
  suggestedTitle?: string | null;
}

/** Build a `pcp_ingest` JSON object from recorded messages. */
export function buildIngestExport(messages: ExportMessage[], options: IngestExportOptions) {
  const warnings: string[] = [];
  const title = options.suggestedTitle ?? null;
  const suggestedTitle = options.mode === 'wild' && title ? redactSecrets(title).text : title;
  let anyRedacted = suggestedTitle !== title;

  const outMessages = messages.map((message) => {
    const redactions: string[] = [];
    function field(value: string) {
      if (options.mode === 'strict') return value;
      const result = redactSecrets(value);
      redactions.push(...result.redactions);
      if (result.redactions.length) anyRedacted = true;
      return result.text;
    }
    return {
      role: message.role,
      content: field(message.content),
      content_type: 'text/markdown',
      created_at: null as string | null,
      observed_at: observedOf(message),
      provider: field(message.provider ?? 'unknown'),
      base_model: field(modelOf(message)),
      source: { recorded_by: 'pcp_export', confidence: 'exact' },
      metadata: { sensitive_redactions: redactions },
    };
  });

  if (options.mode === 'strict') {
    warnings.push('Strict export reproduces stored text exactly and may contain secrets if the session does.');
  } else if (anyRedacted) {
    warnings.push('Wild export: some values matching secret patterns were replaced with <REDACTED>.');
  }

  return {
    schema_version: INGEST_SCHEMA_VERSION,
    session_id: options.sessionId,
    mode: options.mode,
    suggested_session_title: suggestedTitle,
    messages: outMessages,
    compaction: null,
    warnings,
  };
}

// Timeline entries and other compaction details can contain nested JSON.
function redactDetails(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value).text;
  if (Array.isArray(value)) return value.map(redactDetails);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
      [redactSecrets(key).text, redactDetails(entry)]));
  }
  return value;
}

/** Build a `pcp_compact` JSON object from a stored compaction. */
export function buildCompactExport(compaction: ExportCompaction, options: IngestExportOptions) {
  const title = options.suggestedTitle ?? null;
  const wild = options.mode === 'wild';
  const details = (value: unknown) => wild ? redactDetails(value ?? []) : value ?? [];
  return {
    schema_version: INGEST_SCHEMA_VERSION,
    session_id: options.sessionId,
    mode: options.mode,
    suggested_session_title: wild && title ? redactSecrets(title).text : title,
    summary: wild ? redactSecrets(compaction.summary).text : compaction.summary,
    timeline: details(compaction.timeline),
    decisions: details(compaction.decisions),
    requirements: details(compaction.requirements),
    open_questions: details(compaction.open_questions),
    artifacts: details(compaction.artifacts),
    warnings: [] as string[],
  };
}
