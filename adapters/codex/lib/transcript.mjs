import { join } from 'node:path';
import { hookSignal, matchesSource, RolloutGrew, scan, source, visitText } from './rollout-reader.mjs';
export { source };
import { createHash } from 'node:crypto';
import { redactSecrets } from './redact.mjs';
import { atomic, call, diagnostic, locked, json } from './instance.mjs';
import { sessionEventCollector, timedEvents } from './session-stats.mjs';
import { statsBudgetMs, statsScope, uploadSessionStats } from './stats-sync.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const modelName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/+-]{0,99}$/i.test(value) && value !== 'unknown' ? value : undefined;
// Version the message projection separately from the raw rollout hash.
// A pre-filter proof cannot vouch for the new list of visible prompts.
const projection = 2;
const hiddenPart = /^<(environment_context|subagent_notification|permissions instructions|system-reminder|turn_aborted|user_instructions)(?=[\s>])/;

// The native prompt can also flatten several text parts into one string.
// Match a hook at a line boundary, preserving ordinary inline references.
function withoutContext(text) {
  if (!text.includes('<pcp_context')) return text;
  const opening=/^[ \t]*<pcp_context(?=[\s>])/gm, closing='</pcp_context>';
  let start=0, match, result='';
  while ((match=opening.exec(text))) {
    result+=text.slice(start,match.index);
    const end=text.indexOf(closing,opening.lastIndex);
    if (end<0) return result.trim();
    start=end+closing.length;
    if (text[start]==='\r') start++;
    if (text[start]==='\n') start++;
    opening.lastIndex=start;
  }
  return (result+text.slice(start)).trim();
}

// Codex can put a hook and a user request in separate parts of one message.
// Remove injected parts before hashing, recording Stats or deriving the task
// summary. Never expose the middle of a block split across several parts.
export function visibleText(content) {
  if (typeof content === 'string') {
    const text=withoutContext(content.trim());
    return hiddenPart.test(text) ? '' : text;
  }
  const parts=[];
  let closing;
  for (const part of content ?? []) {
    if (!['input_text','output_text','text'].includes(part?.type) || typeof part.text!=='string') continue;
    const text=part.text;
    if (!closing) {
      const tag=hiddenPart.exec(text.trimStart());
      if (tag) closing='</'+tag[1]+'>';
    }
    if (closing) {
      if (text.includes(closing)) closing=undefined;
      continue;
    }
    parts.push(text);
  }
  const visible=withoutContext(parts.join('\n').trim());
  return hiddenPart.test(visible) ? '' : visible;
}

export function spawnParent(meta) {
  const spawn = meta?.source?.subagent?.thread_spawn;
  const parent = spawn?.parent_thread_id;
  if (typeof meta?.id !== 'string' || typeof parent !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parent) ||
      parent.toLowerCase() === meta.id.toLowerCase() || (meta.parent_thread_id && meta.parent_thread_id !== parent)) return;
  return parent;
}
function parser(id, stats, header) {
  const seen = new Map(), messages = [], timing = {actions: new Map(), extra: []};
  let bytes = 0, turnModel, inherited, pendingStart, meta, events, replay = false;
  let compactedThisTurn = false;
  function initialize(p) {
    if (p?.id !== id) throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
    const fork = !!p.forked_from_id || p.subagent_history_start_ordinal != null;
    inherited = !!p.source?.subagent && fork;
    pendingStart = !!p.source?.subagent || fork;
    const nickname = p.agent_nickname || p.source?.subagent?.thread_spawn?.agent_nickname;
    meta = { parent: spawnParent(p), nickname: typeof nickname === 'string' ? nickname.slice(0, 256) : undefined };
    if (!meta.parent && (p.source === 'subagent' || p.source?.subagent)) meta.needsParent = true;
    if (!meta.parent && p.source?.subagent?.thread_spawn?.parent_thread_id != null) meta.parentConflict = true;
    if (stats) events = sessionEventCollector(id, timing, true);
  }
  if (header) initialize(header);

  function message(record) {
    const p = record.payload;
    if (record.type === 'turn_context') {
      turnModel = modelName(p?.model);
      return;
    }
    if (record.type !== 'response_item' || p?.type !== 'message' || !['user','assistant'].includes(p.role) || p.channel === 'analysis' || p.recipient) return;
    const text = visibleText(p.content);
    if (!text) return;
    const time = Date.parse(record.timestamp) || null;
    const hash = digest(JSON.stringify(['codex', id, p.role, time, text]));
    const occurrence = seen.get(hash) || 0; seen.set(hash, occurrence + 1);
    const content = redactSecrets(text).text;
    if (content.length > 100000) throw Error('TRANSCRIPT_MESSAGE_TOO_LARGE');
    bytes += Buffer.byteLength(content);
    if (messages.length >= 20000 || bytes > 64 * 1024 * 1024) throw Error('TRANSCRIPT_TOO_LARGE');
    const model = p.role === 'assistant' && (modelName(p.model) || turnModel);
    const external_id = `${hash}:${occurrence}`;
    // Copy a trimmed slice so a short message cannot pin its whole record.
    messages.push({ external_id, role: p.role, content: (' ' + content).slice(1), provider: 'codex',
      ...(model && { base_model: model }),
      ...(time && time >= 946684800000 ? { provider_timestamp: new Date(time).toISOString() } : {}) });
    return external_id;
  }

  function add(record, sequence) {
    if (!meta) {
      if (record?.type !== 'session_meta') return;
      initialize(record.payload);
      // Legacy exports may put the header after earlier events. Replay those
      // only with the ancestry policy known, without retaining their raw data.
      if (sequence > 0) replay = record.payload;
    }
    if (replay) return;
    if (record.type === 'event_msg' && ['task_started','turn_started'].includes(record.payload?.type)) {
      inherited = pendingStart = false;
      compactedThisTurn = false;
      turnModel = undefined;
    }
    if (inherited) return;
    // Remember a local generation independently of optional telemetry. The
    // durable record may be followed by a legacy notification of the same
    // operation. Never retain the summary or replacement history.
    if (!pendingStart && (record.type==='compacted' ||
        (!compactedThisTurn && record.type==='event_msg' && record.payload?.type==='context_compacted'))) {
      meta.compaction=sequence+':'+(Date.parse(record.timestamp) || 0);
      compactedThisTurn=true;
    }
    const visible = message(record);
    if (events && !pendingStart) {
      try { events.add(record, sequence, visible); }
      catch { events = undefined; }
    }
  }

  function finish() {
    if (!meta) throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
    const rollout = { messages, ...meta };
    if (events) {
      try {
        rollout.events = events.finish();
        const enhanced = timedEvents(rollout.events, timing);
        if (enhanced !== rollout.events) rollout.timedEvents = enhanced;
        const detailed = events.detailed(enhanced);
        if (detailed && detailed !== enhanced) rollout.detailedEvents = detailed;
      } catch { /* Optional telemetry must not block transcript verification. */ }
    }
    return rollout;
  }
  return { add, finish, get replay() { return replay; } };
}

export function parseRollout(text, id, { stats = false } = {}) {
  let reader = parser(id, stats);
  visitText(text, reader.add);
  if (reader.replay) {
    reader = parser(id, stats, reader.replay);
    visitText(text, reader.add);
  }
  return reader.finish();
}

export async function readRollout(cfg, hook, { stats = false, lease, prefix } = {}) {
  const signal = hookSignal(cfg);
  signal?.throwIfAborted();
  const file = await source(cfg, hook);
  const id = hook.session_id;
  const scope = lease && await statsScope(cfg, id, lease).catch(() => undefined);
  stats ||= !!scope;
  let reader = parser(id, stats);
  const proof = await scan(file, reader.add, undefined, { prefix, signal });
  if (reader.replay) {
    reader = parser(id, stats, reader.replay);
    const replay = await scan(file, reader.add, proof.bytes, { verify: { ...proof, file }, signal });
    if (replay?.fingerprint !== proof.fingerprint) throw Error('SOURCE_CHANGED');
  }
  signal?.throwIfAborted();
  return { ...proof, ...reader.finish(), id, file, statsRevision: scope?.revision };
}
export function parseTranscript(text, id) {
  return parseRollout(text, id).messages;
}
export async function track(cfg, hook) {
  const file = await source(cfg, hook);
  await atomic(join(cfg.stateDir, 'sessions', `${hook.session_id}.json`), JSON.stringify({ session_id: hook.session_id, transcript_path: file }));
  return file;
}
const receiptPath = (cfg, id) => join(cfg.stateDir, 'receipts', id + '.json');

// Produce the server's canonical JSON array digest without constructing a
// second transcript-sized string. Prefix hints also cover model metadata.
function messageDigest(messages, count = messages.length, full = false) {
  const hash = createHash('sha256').update('[');
  for (let i = 0; i < count; i++) {
    const m = messages[i];
    if (i) hash.update(',');
    hash.update(JSON.stringify(full ? m : [m.external_id, m.role, m.content]));
  }
  return hash.update(']').digest('hex');
}

async function verifySnapshot(cfg, base, lease, snapshot, request, scope, timeout) {
  const { messages, bytes } = snapshot;
  const checked = await call(cfg, 'sync', { ...base, messages: [],
    expected_ids: messages.map(m => m.external_id),
    expected_hash: messageDigest(messages) }, request, timeout);
  if (!checked.verified || !checked.session_id || (lease && checked.session_id !== lease.remoteId) ||
      checked.external_key !== (lease?.externalKey || cfg.deviceId + ':codex:' + base.native_id) ||
      checked.sync?.source_fingerprint !== base.fingerprint || checked.sync?.state !== 'synced') {
    throw Error('REMOTE_TRANSCRIPT_MISMATCH');
  }
  return { projection, fingerprint: base.fingerprint, bytes, baseUrl: cfg.baseUrl, instance_id: cfg.instanceId,
    session_id: checked.session_id, turns: messages.length, verified_at: Date.now(),
    ...(lease && { run_id: lease.runId }), ...(scope && { stats_revision: scope.revision }),
    ...(checked.stats_version === 1 && { stats_version: 1 }),
    ...(scope && checked.stats_version === 1 && checked.stats_timing_version === 1 && {
      stats_timing_version: 1,
      ...(checked.stats_detail_version === 1 && { stats_detail_version: 1 }),
    }) };
}

// Optional Stats replies may arrive after the writer or its local proof has
// changed. Never persist a capability downgrade over a replacement receipt.
async function checkReceipt(cfg, id, receipt, checkBinding) {
  await checkBinding?.();
  if (JSON.stringify(await json(receiptPath(cfg, id), null)) !== JSON.stringify(receipt)) {
    throw Error('STATS_RECEIPT_CHANGED');
  }
}

async function reportStats(cfg, id, lease, receipt, collect, request, deadline, checkBinding) {
  const current = () => checkReceipt(cfg, id, receipt, checkBinding);
  try {
    await uploadSessionStats(cfg, id, lease, receipt, collect, request, deadline, current);
  } catch (error) {
    // A server rollback can invalidate a cached timing capability. Reuse the
    // verified base report on the next retry, without resending any messages.
    if (receipt.stats_timing_version === 1 && error?.code === 'INVALID_SESSION_STATS') {
      try { await current(); } catch { return; }
      if (receipt.stats_detail_version === 1) delete receipt.stats_detail_version;
      else delete receipt.stats_timing_version;
      await atomic(receiptPath(cfg, id), JSON.stringify(receipt)).catch(() => {});
      return;
    }
    // A preference can change after verification. Forget just the capability.
    // A missing run receipt needs another proof on the next active hook.
    if (!['STATS_DISABLED', 'STATS_UNVERIFIED'].includes(error?.code)) return;
    try { await current(); } catch { return; }
    delete receipt.stats_version;
    delete receipt.stats_timing_version;
    delete receipt.stats_detail_version;
    if (error.code === 'STATS_UNVERIFIED') delete receipt.stats_revision;
    await atomic(receiptPath(cfg, id), JSON.stringify(receipt)).catch(() => {});
  }
}

// Optional statistics are collected only when consent, the server capability
// and the verified source all agree and the upload is still outstanding.
async function collectStats(cfg, hook, proof) {
  const data = await readRollout(cfg, hook, { stats: true });
  if (data.fingerprint === proof.fingerprint) return data;
}

async function retryStats(cfg, hook, lease, receipt, request, checkBinding) {
  const id = hook.session_id;
  const deadline = Date.now() + statsBudgetMs;
  const scope = await statsScope(cfg, id, lease);
  if (!scope || !receipt.turns || receipt.session_id !== lease.remoteId) return receipt;
  let rollout;
  if (receipt.run_id !== lease.runId || receipt.stats_revision !== scope.revision ||
      (receipt.stats_version !== 1 && Date.now() - receipt.verified_at >= 60_000)) {
    rollout = await collectStats(cfg, hook, receipt);
    const timeout = Math.min(deadline - Date.now(), 6000, Date.parse(lease.expiresAt) - Date.now());
    if (!rollout || timeout <= 0) return receipt;
    const base = { native_id: id, run_id: lease.runId, fingerprint: receipt.fingerprint };
    const next = await verifySnapshot(cfg, base, lease, rollout, request, scope, timeout);
    if (!await matchesSource(cfg, hook, next)) return receipt;
    await checkReceipt(cfg, id, receipt, checkBinding);
    await atomic(receiptPath(cfg, id), JSON.stringify(next));
    receipt = next;
  }
  await reportStats(cfg, id, lease, receipt,
    () => rollout ?? collectStats(cfg, hook, receipt), request, deadline, checkBinding);
  return receipt;
}

export async function receiptMatches(cfg, hook, remoteId, retry) {
  const receipt = await json(receiptPath(cfg, hook.session_id), null);
  if (receipt?.projection !== projection || receipt.baseUrl !== cfg.baseUrl || receipt.instance_id !== cfg.instanceId ||
      receipt.session_id !== remoteId || !await matchesSource(cfg, hook, receipt)) return false;
  if (retry) await retryStats(cfg, hook, retry.lease, receipt, retry.request).catch(() => {});
  return true;
}

const activeProof = (cfg, lease, proof) => !lease?.force && proof?.baseUrl === cfg.baseUrl &&
  proof.instance_id === cfg.instanceId && (!lease || proof.session_id === lease.remoteId) &&
  proof.verified_at <= Date.now() && Date.now() - proof.verified_at < 300_000;

const recentProof = (cfg,lease,proof) => proof?.projection===projection && activeProof(cfg,lease,proof);

// An active transcript may grow while the last batches are still in flight.
// Reuse only a matching, recently verified message prefix on that same run.
// This is a transfer hint, never a receipt. The entire message set must pass
// the ordinary remote verification and a stable local rehash on every retry.
async function previousPrefix(cfg, lease, file, messages) {
  if (!lease || lease.status !== 'active' || lease.force || messages.length < 20) return 0;
  const hint = await json(file, null).catch(() => null);
  if (!hint || hint.run_id !== lease.runId || !recentProof(cfg, lease, hint) ||
      !Number.isSafeInteger(hint.count) || hint.count < 20 || hint.count > messages.length) return 0;
  return messageDigest(messages, hint.count, true) === hint.digest ? hint.count : 0;
}

async function transfer(cfg, base, lease, snapshot, request, scope, from, onHeartbeat) {
  let statsLease = lease;
  const { messages } = snapshot;
  for (let i = from; i < messages.length; i += 20) {
    if (lease) {
      const heartbeat = await call(cfg, 'lifecycle', { native_id: base.native_id, run_id: lease.runId, action: 'heartbeat' }, request);
      await onHeartbeat?.(heartbeat);
      if (heartbeat?.session_id === lease.remoteId && heartbeat?.lease?.run_id === lease.runId && heartbeat?.lease?.expires_at) {
        statsLease = { ...lease, expiresAt: heartbeat.lease.expires_at };
      }
    }
    await call(cfg, 'sync', { ...base, messages: messages.slice(i, i + 20) }, request);
  }
  const receipt = await verifySnapshot(cfg, base, lease, snapshot, request, scope);
  return { receipt, statsLease };
}

export async function syncTranscript(cfg, hook, request = fetch, lease, prepared, { lifecycle = false, checkBinding, onHeartbeat } = {}) {
  const id = hook.session_id;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '')) throw Error('INVALID_SESSION_ID');
  // A heartbeat, proof or previous batch can outlive the writer. Validate
  // the retry immediately before each request, including optional Stats.
  if (checkBinding) {
    const send = request;
    request = async (...args) => {
      await checkBinding();
      hookSignal(cfg)?.throwIfAborted();
      return send(...args);
    };
  }
  return locked(join(cfg.stateDir, `${id}.lock`), async () => {
    try {
      const receiptFile = receiptPath(cfg, id);
      const old = await json(receiptFile, null);
      const reusable = recentProof(cfg, lease, old);
      if (!prepared && reusable && (!lease || old.run_id === lease.runId) && await matchesSource(cfg, hook, old)) {
        return retryStats(cfg, hook, lease, old, request, checkBinding).catch(() => old);
      }
      const snapshot = prepared ?? await readRollout(cfg, hook, { lease });
      if (snapshot.id !== id || snapshot.file !== await source(cfg, hook)) throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
      const { messages, fingerprint } = snapshot;
      const recent = reusable && old.fingerprint === fingerprint;
      if (recent && (!lease || old.run_id === lease.runId)) {
        if (prepared && !await matchesSource(cfg, hook, old, snapshot)) throw Error('SOURCE_CHANGED');
        return retryStats(cfg, hook, lease, old, request, checkBinding).catch(() => old);
      }
      if (!messages.length && !lease) return;
      const scope = await statsScope(cfg, id, lease).catch(() => undefined);
      const base = { native_id: id, fingerprint, ...(lease ? {run_id:lease.runId} : {}) };
      const hintFile = join(cfg.stateDir, 'transfer-prefix', id + '.json');
      // An expired receipt for this exact file and a forced close replay all rows.
      // A just-upgraded writer can validate the new IDs and digest remotely
      // before uploading any content. A mismatch follows the normal repair.
      const upgrading = old && old.projection===undefined && old.fingerprint===fingerprint &&
        activeProof(cfg,lease,old) && (!lease || old.run_id===lease.runId);
      const prefix = recent || upgrading ? messages.length : old?.fingerprint === fingerprint ? 0 :
        await previousPrefix(cfg, lease, hintFile, messages);
      let result;
      try {
        result = await transfer(cfg, base, lease, snapshot, request, scope, prefix, onHeartbeat);
      } catch (error) {
        if (!prefix || error.code !== 'REMOTE_TRANSCRIPT_MISMATCH') throw error;
        result = await transfer(cfg, base, lease, snapshot, request, scope, 0, onHeartbeat);
      }
      const { receipt, statsLease } = result;
      await checkBinding?.();
      hookSignal(cfg)?.throwIfAborted();
      if (lease?.status === 'active' && !lease.force && messages.length >= 20) {
        await atomic(hintFile, JSON.stringify({ projection, instance_id: cfg.instanceId, baseUrl: cfg.baseUrl,
          run_id: lease.runId, session_id: lease.remoteId, verified_at: receipt.verified_at,
          count: messages.length, digest: messageDigest(messages, messages.length, true) })).catch(() => {});
      }
      let changed;
      try {
        if (!await matchesSource(cfg, hook, receipt, snapshot)) changed = Error('SOURCE_CHANGED');
      } catch (error) { changed = error; }
      await checkBinding?.();
      // After a timeout the hook cannot send an invalidation or vouch for
      // the server proof. Leave the previous receipt for the watcher.
      hookSignal(cfg)?.throwIfAborted();
      if (changed) {
        // Undo the server's confirmation before allowing a retry. The caller
        // must distinguish a growing source from a busy local sync lock.
        await call(cfg, 'sync', { ...base, messages: [] }, request);
        if (lifecycle) throw changed;
        await diagnostic(cfg, 'SOURCE_CHANGED', id); return;
      }
      await atomic(receiptFile, JSON.stringify(receipt));
      await diagnostic(cfg, 'SYNC_CONFIRMED', id);
      if (scope) {
        await reportStats(cfg, id, statsLease, receipt,
          () => snapshot.statsRevision === scope.revision ? snapshot : collectStats(cfg, hook, receipt),
          request, Date.now() + statsBudgetMs, checkBinding);
      }
      return receipt;
    } catch (e) {
      if (!lifecycle) await diagnostic(cfg, e instanceof RolloutGrew ? 'SOURCE_CHANGED' : 'SYNC_FAILED', id);
      throw e;
    }
  });
}
