import { join } from 'node:path';
import { atomic, call, json, load, locked } from '../codex/lib/instance.mjs';
import { contextWriter } from '../codex/lib/context.mjs';
import { statsHash } from '../codex/lib/session-stats.mjs';
import { statsEnrollment } from '../codex/lib/stats-sync.mjs';
import { batches } from '../session-import/lib.mjs';
import { nativeSession, openCodeSnapshot } from './stats-events.mjs';

const adapter = 'opencode';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

// Registration belongs to task-context. The recorder cannot invent a new
// session, replace a writer, or use a manager token from Session Manager.
async function registration(cfg, id) {
  const state = await json(join(cfg.stateDir, adapter, id + '.json'), null);
  if (state?.registered !== true || state.adapter !== adapter || state.native_id !== id ||
      !uuid(state.run_id) || !state.binding?.session_id || !state.binding.task_id) return;
  const {session_id, task_id, external_key} = state.binding;
  const writer = contextWriter(cfg, [adapter, id, state.run_id, session_id, task_id, external_key]);
  if (writer !== state.writer) return;
  const consent = await statsEnrollment(cfg);
  if (!consent) return;
  const {settings} = consent;
  if (external_key !== settings.device_id + ':opencode:' + id) return;
  const scope = statsHash([writer, settings.instance_id, settings.device_id, settings.revision, consent.revision]);
  return {scope, session_id, task_id, external_key, device:settings.device_id, run_id:state.run_id};
}

export async function recordingScope(id) {
  if (!nativeSession(id)) return;
  return (await registration(await load(), id))?.scope;
}

function negotiated(row, receipt) {
  const {detail, action, ...event} = row;
  if (receipt.stats_detail_version === 1 && detail) event.detail = detail;
  if (receipt.stats_timing_version === 1 && action &&
      (action !== 'response_elapsed' || receipt.stats_detail_version === 1)) event.action = action;
  return event;
}

export async function syncOpenCode(client, id, {configFile, request = fetch, active = () => true} = {}) {
  if (!nativeSession(id) || !active()) return;
  const cfg = await load(configFile);
  const run = await registration(cfg, id);
  if (!run) return;
  const file = join(cfg.stateDir, adapter, id + '.stats.json');
  return locked(file + '.lock', async () => {
    const deadline = Date.now() + 30_000;
    const check = async () => {
      const current = await load(cfg.configFile);
      if (current.stateDir !== cfg.stateDir || (await registration(current, id))?.scope !== run.scope ||
          !active()) throw Error('OPENCODE_REGISTRATION_CHANGED');
    };
    await check();
    const options = {path:{id}, signal:AbortSignal.timeout(10_000)};
    const {data:session} = await client.session.get(options);
    if (session?.id !== id || session.metadata?.imported || session.time?.archived) return;
    const prior = await json(file, null);
    const progress = prior?.scope === run.scope ? prior : {scope:run.scope};
    // A restart changes the run and its writer. Keep only event order for
    // the same bound session, never sync receipts or prior authorizations.
    const source = statsHash([cfg.baseUrl,run.session_id,run.external_key]);
    const keys = prior?.source === source && Array.isArray(prior.order) ? prior.order : [];
    const order = new Map(keys.map((key,index) => [key,index]));
    const {data:records} = await client.session.messages(options, run.scope);
    const {messages, events, fingerprint, expected_ids, expected_hash} = openCodeSnapshot(id, records, order);
    if (!messages.length) return;
    if (progress.complete === fingerprint) return;
    const identity = {adapter, native_id:id, run_id:run.run_id};
    let expiry = deadline;
    async function send(route, body) {
      await check();
      const timeout = Math.min(expiry - Date.now(), 6000);
      if (timeout <= 0) throw Error('OPENCODE_TIMEOUT');
      return call(cfg, route, {...identity, ...body}, request, timeout);
    }
    const matches = reply => reply?.session_id === run.session_id && reply.external_key === run.external_key;
    let lease;
    try {
      lease = await send('lifecycle', {action:'heartbeat'});
    } catch (error) {
      // A long tool can outlive a lease. Only renew the registered run.
      // The server rejects retired runs and an active competing writer.
      if (error.status !== 409 || error.code !== 'SESSION_LOCK_REQUIRED') throw error;
      lease = await send('lifecycle', {action:'start'});
    }
    if (!matches(lease) || lease.task_id !== run.task_id || lease.lease?.run_id !== run.run_id ||
        !(Date.parse(lease.lease.expires_at) > Date.now())) throw Error('OPENCODE_LEASE_REJECTED');
    expiry = Math.min(expiry, Date.parse(lease.lease.expires_at));

    // Retain only digests. Recheck the complete ordered transcript with the
    // server on every new snapshot, even if only tool details have changed.
    const known = new Set(progress.messages);
    const messageHashes = messages.map(statsHash);
    const save = () => atomic(file, JSON.stringify(progress));
    progress.source = source;
    progress.order = [...order.keys()];
    for (const batch of batches(messages.filter((_, i) => !known.has(messageHashes[i])))) {
      const reply = await send('sync', {fingerprint, messages:batch});
      if (!matches(reply)) throw Error('OPENCODE_SYNC_REJECTED');
      for (const m of batch) known.add(statsHash(m));
      progress.messages = [...known];
      await save();
    }
    const receipt = await send('sync', {fingerprint, messages:[], expected_ids, expected_hash});
    const sync = receipt?.sync;
    if (!matches(receipt) || receipt.verified !== true || sync?.state !== 'synced' || sync.provider !== adapter ||
        sync.device_id !== run.device || sync.source_fingerprint !== fingerprint) {
      throw Error('OPENCODE_UNVERIFIED');
    }
    if (receipt.stats_version !== 1) return {synced:true, stats:'unsupported'};
    // Persist new assignments before the first Stats request, including
    // tool-only snapshots where no transcript batch caused a save.
    if (keys.length !== order.size || prior?.scope !== run.scope) await save();
    const rows = events.map(event => negotiated(event, receipt));
    const accepted = new Set(progress.accepted);
    const pending = rows.filter(row => !accepted.has(statsHash(row)));
    for (let offset = 0; offset < pending.length; offset += 100) {
      const batch = pending.slice(offset, offset + 100);
      if (Buffer.byteLength(JSON.stringify({ ...identity, fingerprint, events:batch })) > 256 * 1024) {
        throw Error('OPENCODE_STATS_TOO_LARGE');
      }
      const result = await send('session-stats', {fingerprint, events:batch});
      if (result?.accepted !== batch.length) throw Error('OPENCODE_STATS_UNCONFIRMED');
      for (const row of batch) accepted.add(statsHash(row));
      progress.accepted = [...accepted];
      await save();
    }
    if (receipt.stats_detail_version === 1 && receipt.stats_timing_version === 1) progress.complete = fingerprint;
    progress.accepted = rows.map(statsHash);
    progress.messages = messageHashes;
    await save();
    return {synced:true, stats:'confirmed'};
  });
}

// Both plugin APIs can report multiple completions during a single snapshot.
// Run one job per session and coalesce additional requests into one refresh.
export function createStatsRecorder(client, record = syncOpenCode) {
  const jobs = new Map();
  let disposed = false;

  function schedule(id) {
    if (disposed || !nativeSession(id)) return;
    const current = jobs.get(id);
    if (current) {
      current.refresh = true;
      return current.promise;
    }
    const job = {};
    jobs.set(id, job);
    const active = () => !disposed && jobs.get(id) === job;
    job.promise = (async () => {
      do {
        job.refresh = false;
        try {
          await record(client, id, {active});
        } catch {
          // Network and SDK errors can contain auth headers or transcript
          // content. Retry unfinished batches on the next idle notification.
          if (active()) console.warn('ContextShare OpenCode sync incomplete. Will retry on the next idle event.');
        }
      } while (active() && job.refresh);
    })().finally(() => {
      if (active()) jobs.delete(id);
    });
    return job.promise;
  }

  return {
    schedule,
    cancel(id) { jobs.delete(id); },
    flush: () => Promise.allSettled([...jobs.values()].map(job => job.promise)),
    dispose() {
      disposed = true;
      jobs.clear();
    },
  };
}
