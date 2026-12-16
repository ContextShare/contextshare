import { readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, basename, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { redactSecrets } from './redact.mjs';
import { atomic, call, diagnostic, locked, json } from './instance.mjs';
import { sessionEvents, timedEvents } from './session-stats.mjs';
import { statsBudgetMs, statsScope, uploadSessionStats } from './stats-sync.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const modelName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/+-]{0,99}$/i.test(value) && value !== 'unknown' ? value : undefined;
export function spawnParent(meta) {
  const spawn = meta?.source?.subagent?.thread_spawn;
  const parent = spawn?.parent_thread_id;
  if (typeof parent !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parent) ||
      parent === meta.id || (meta.parent_thread_id && meta.parent_thread_id !== parent)) return;
  return parent;
}
export function parseRollout(text, id, { stats = false } = {}) {
  const records = text.split('\n').filter(x => x.trim()).map(line => JSON.parse(line));
  const meta = records.find(r => r.type === 'session_meta')?.payload;
  if (meta?.id !== id) throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
  const parent = spawnParent(meta);
  // Forked workers replay the parent's messages before their first native turn.
  // The history ordinal is not a JSONL line number. Wait for the turn boundary.
  let inherited = !!meta.source?.subagent && !!(meta.forked_from_id || meta.subagent_history_start_ordinal != null);
  const visible = stats ? new Map() : undefined;
  let start = stats && (meta.source?.subagent || meta.forked_from_id || meta.subagent_history_start_ordinal != null)
    ? records.length : 0;
  const seen = new Map(), messages = [];
  let turnModel;
  for (const [sequence, record] of records.entries()) {
    const p = record.payload;
    if (inherited) {
      if (record.type !== 'event_msg' || !['task_started','turn_started'].includes(p?.type)) continue;
      inherited = false;
    }
    if (record.type === 'event_msg' && ['task_started','turn_started'].includes(p?.type)) {
      turnModel = undefined;
      if (start === records.length) start = sequence;
    }
    if (record.type === 'turn_context') {
      turnModel = modelName(p?.model);
      continue;
    }
    if (record.type !== 'response_item' || p?.type !== 'message' || !['user','assistant'].includes(p.role) || p.channel === 'analysis' || p.recipient) continue;
    const text = (typeof p.content === 'string' ? p.content : (p.content || []).filter(c => ['input_text','output_text','text'].includes(c.type)).map(c => c.text || '').join('\n')).trim();
    if (!text || /^<(environment_context|subagent_notification|permissions instructions|system-reminder|turn_aborted|user_instructions|pcp_context)[ >]/.test(text)) continue;
    const time = Date.parse(record.timestamp) || null;
    const hash = digest(JSON.stringify(['codex', id, p.role, time, text]));
    const occurrence = seen.get(hash) || 0; seen.set(hash, occurrence + 1);
    const content = redactSecrets(text).text;
    if (content.length > 100000) throw Error('TRANSCRIPT_MESSAGE_TOO_LARGE');
    // Model metadata must not change the stable message identity on replay.
    const model = p.role === 'assistant' && (modelName(p.model) || turnModel);
    messages.push({ external_id: `${hash}:${occurrence}`, role: p.role, content, provider: 'codex',
      ...(model && { base_model: model }),
      ...(time && time >= 946684800000 ? { provider_timestamp: new Date(time).toISOString() } : {}) });
    visible?.set(sequence, messages.at(-1).external_id);
  }
  if (messages.length > 20000) throw Error('TRANSCRIPT_TOO_LARGE');
  const rollout = {messages, parent, nickname: meta.agent_nickname || meta.source?.subagent?.thread_spawn?.agent_nickname};
  if (stats) {
    // Optional metadata must never break the ordinary message parser.
    try {
      const timing = {actions: new Map(), extra: []};
      rollout.events = sessionEvents(id, records, visible, start, timing);
      // The server confirms capabilities after transcript verification. Keep
      // both projections free of raw data without parsing the source twice.
      const enhanced = timedEvents(rollout.events, timing);
      if (enhanced !== rollout.events) rollout.timedEvents = enhanced;
    }
    catch { /* Retry projection from the same verified source on the next poll. */ }
  }
  return rollout;
}
export function parseTranscript(text, id) {
  return parseRollout(text, id).messages;
}
export async function source(cfg, hook) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(hook.session_id || '')) throw Error('INVALID_SESSION_ID');
  const root = await realpath(join(cfg.codexHome, 'sessions'));
  const file = await realpath(hook.transcript_path), rel = relative(root, file);
  if (rel.startsWith('..') || isAbsolute(rel) || !basename(file).endsWith(`-${hook.session_id}.jsonl`)) throw Error('TRANSCRIPT_OUTSIDE_CODEX');
  if ((await stat(file)).size > 64 * 1024 * 1024) throw Error('TRANSCRIPT_TOO_LARGE');
  return file;
}
export async function track(cfg, hook) {
  const file = await source(cfg, hook);
  await atomic(join(cfg.stateDir, 'sessions', `${hook.session_id}.json`), JSON.stringify({ session_id: hook.session_id, transcript_path: file }));
  return file;
}
const receiptPath = (cfg, id) => join(cfg.stateDir, 'receipts', id + '.json');

async function verifySnapshot(cfg, base, lease, messages, request, scope, timeout) {
  const checked = await call(cfg, 'sync', { ...base, messages: [],
    expected_ids: messages.map(m => m.external_id),
    expected_hash: digest(JSON.stringify(messages.map(m => [m.external_id, m.role, m.content]))) }, request, timeout);
  if (!checked.verified || checked.external_key !== (lease?.externalKey || cfg.deviceId + ':codex:' + base.native_id) ||
      checked.sync?.source_fingerprint !== base.fingerprint || checked.sync?.state !== 'synced') {
    throw Error('REMOTE_TRANSCRIPT_MISMATCH');
  }
  return { fingerprint: base.fingerprint, baseUrl: cfg.baseUrl, instance_id: cfg.instanceId, session_id: checked.session_id,
    turns: messages.length, verified_at: Date.now(), ...(lease && { run_id: lease.runId }),
    ...(scope && { stats_revision: scope.revision }), ...(checked.stats_version === 1 && { stats_version: 1 }),
    ...(scope && checked.stats_version === 1 && checked.stats_timing_version === 1 && { stats_timing_version: 1 }) };
}

async function reportStats(cfg, id, lease, receipt, collect, request, deadline) {
  try {
    await uploadSessionStats(cfg, id, lease, receipt, collect, request, deadline);
  } catch (error) {
    // A server rollback can invalidate a cached timing capability. Reuse the
    // verified base report on the next retry, without resending any messages.
    if (receipt.stats_timing_version === 1 && error?.code === 'INVALID_SESSION_STATS') {
      delete receipt.stats_timing_version;
      await atomic(receiptPath(cfg, id), JSON.stringify(receipt)).catch(() => {});
      return;
    }
    // A preference can change after verification. Forget just the capability.
    // A missing run receipt needs another proof on the next active hook.
    if (!['STATS_DISABLED', 'STATS_UNVERIFIED'].includes(error?.code)) return;
    delete receipt.stats_version;
    delete receipt.stats_timing_version;
    if (error.code === 'STATS_UNVERIFIED') delete receipt.stats_revision;
    await atomic(receiptPath(cfg, id), JSON.stringify(receipt)).catch(() => {});
  }
}

// A changed opt-in or a previously unavailable server feature needs a new
// verification, not another transcript upload. Never renew an idle lease here.
async function retryStats(cfg, id, lease, receipt, file, text, request) {
  const deadline = Date.now() + statsBudgetMs;
  const scope = await statsScope(cfg, id, lease);
  if (!scope || !receipt.turns || receipt.session_id !== lease.remoteId) return receipt;
  let rollout;
  if (receipt.run_id !== lease.runId || receipt.stats_revision !== scope.revision ||
      (receipt.stats_version !== 1 && Date.now() - receipt.verified_at >= 60_000)) {
    rollout = parseRollout(text, id, { stats: true });
    const timeout = Math.min(deadline - Date.now(), 6000, Date.parse(lease.expiresAt) - Date.now());
    if (timeout <= 0) return receipt;
    const base = { native_id: id, run_id: lease.runId, fingerprint: receipt.fingerprint };
    const next = await verifySnapshot(cfg, base, lease, rollout.messages, request, scope, timeout);
    if (next.session_id !== lease.remoteId || digest(await readFile(file, 'utf8')) !== base.fingerprint) return receipt;
    await atomic(receiptPath(cfg, id), JSON.stringify(next));
    receipt = next;
  }
  await reportStats(cfg, id, lease, receipt,
    () => rollout ?? parseRollout(text, id, { stats: true }), request, deadline);
  return receipt;
}
export async function receiptMatches(cfg, hook, remoteId, retry) {
  const receipt = await json(receiptPath(cfg, hook.session_id), null);
  if (!receipt || receipt.baseUrl !== cfg.baseUrl || receipt.instance_id !== cfg.instanceId ||
      receipt.session_id !== remoteId) return false;
  const file = await source(cfg, hook), text = await readFile(file, 'utf8');
  if (receipt.fingerprint !== digest(text)) return false;
  if (retry) await retryStats(cfg, hook.session_id, retry.lease, receipt, file, text, retry.request).catch(() => {});
  return true;
}
export async function syncTranscript(cfg, hook, request = fetch, lease) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(hook.session_id || '')) throw Error('INVALID_SESSION_ID');
  return locked(join(cfg.stateDir, `${hook.session_id}.lock`), async () => {
    try {
      const file = await source(cfg, hook), text = await readFile(file, 'utf8'), fingerprint = digest(text);
      const receiptFile = receiptPath(cfg, hook.session_id);
      const old = await json(receiptFile, null);
      const recent = !lease?.force && old?.fingerprint === fingerprint && old.baseUrl === cfg.baseUrl &&
        old.instance_id === cfg.instanceId && (!lease || old.session_id === lease.remoteId) && Date.now() - (old.verified_at || 0) < 300000;
      if (recent && (!lease || old.run_id === lease.runId)) {
        return retryStats(cfg, hook.session_id, lease, old, file, text, request).catch(() => old);
      }
      const scope = await statsScope(cfg, hook.session_id, lease).catch(() => undefined);
      const started = Date.now();
      const rollout = parseRollout(text, hook.session_id, { stats: !!scope });
      const { messages } = rollout;
      const preparation = Date.now() - started;
      if (!messages.length && !lease) return;
      const base = { native_id: hook.session_id, fingerprint, ...(lease ? {run_id:lease.runId} : {}) };
      let statsLease = lease;
      // A new run on a recent identical snapshot must verify its own run ID.
      // Only changed, expired or final snapshots need the full message replay.
      for (let i = 0; !recent && i < messages.length; i += 20) {
        if (lease) {
          const heartbeat = await call(cfg, 'lifecycle', { native_id: hook.session_id, run_id: lease.runId, action: 'heartbeat' }, request);
          if (heartbeat?.session_id === lease.remoteId && heartbeat?.lease?.run_id === lease.runId && heartbeat?.lease?.expires_at) {
            statsLease = { ...lease, expiresAt: heartbeat.lease.expires_at };
          }
        }
        await call(cfg, 'sync', { ...base, messages: messages.slice(i, i + 20) }, request);
      }
      const receipt = await verifySnapshot(cfg, base, lease, messages, request, scope);
      if (digest(await readFile(file, 'utf8')) !== fingerprint) {
        await call(cfg, 'sync', { ...base, messages: [] }, request);
        await diagnostic(cfg, 'SOURCE_CHANGED', hook.session_id); return;
      }
      await atomic(receiptFile, JSON.stringify(receipt));
      await diagnostic(cfg, 'SYNC_CONFIRMED', hook.session_id);
      if (scope && preparation < statsBudgetMs) {
        await reportStats(cfg, hook.session_id, statsLease, receipt, () => rollout, request,
          Date.now() + statsBudgetMs - preparation);
      }
      return receipt;
    } catch (e) { await diagnostic(cfg, 'SYNC_FAILED', hook.session_id); throw e; }
  });
}
