import { lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { atomic, call, json, origin } from './instance.mjs';
import { statsHash, maxStatsEvents } from './session-stats.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

async function enrollment(cfg) {
  const settings = await json(join(cfg.stateDir, 'settings.json'), null);
  if (!settings || settings.purpose !== 'upload' || settings.session_id !== null ||
      !['plugin', 'helper'].includes(settings.client_type) ||
      typeof settings.instance_id !== 'string' || !/^[\w.-]{1,128}$/.test(settings.instance_id) ||
      typeof settings.device_id !== 'string' || !/^[\w.-]{1,80}$/.test(settings.device_id)) return;
  const scope = statsHash([origin(cfg.baseUrl), settings.instance_id, settings.device_id]);
  const directory = join(cfg.stateDir, 'session-stats', scope);
  const flag = join(directory, 'consent.json');
  if (cfg.configFile && resolve(flag) === resolve(cfg.configFile)) throw Error('INVALID_STATS_PATH');
  return { directory, flag, settings };
}

async function consent(flag) {
  try {
    const file = await lstat(flag);
    if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077))) return;
    const value = await json(flag, null);
    if (value?.enabled === true) return value;
  } catch { return; }
}

// Keep the local choice separate from credentials, server settings and
// transcript receipts. A replacement device enrollment starts disabled.
export async function configureStats(cfg, mode) {
  if (!['on', 'off', 'status'].includes(mode)) throw Error('STATS_NEEDS_ON_OFF_OR_STATUS');
  const target = await enrollment(cfg);
  if (mode === 'status') return !!target && !!await consent(target.flag);
  if (!target || (mode === 'on' && target.settings.config?.sync_enabled !== true)) {
    throw Error('STATS_NEEDS_BOUND_UPLOAD_SYNC');
  }
  const enabled = mode === 'on';
  await atomic(target.flag, JSON.stringify({ enabled, ...(enabled && { revision: randomUUID() }) }));
  return enabled;
}

export async function statsEnrollment(cfg) {
  const target = await enrollment(cfg);
  if (target?.settings.config?.sync_enabled !== true) return;
  const local = await consent(target.flag);
  if (local) return {settings: target.settings, revision: local.revision};
}

export async function statsScope(cfg, id, lease) {
  if (!lease || !['active', 'closing'].includes(lease.status) ||
      !uuid(id) || !uuid(lease.runId) || !(Date.parse(lease.expiresAt) > Date.now()) ||
      !lease.remoteId || lease.instanceId !== cfg.instanceId || lease.baseUrl !== cfg.baseUrl) return;
  const prefix = cfg.deviceId + ':codex:';
  if (!lease.externalKey?.startsWith(prefix) || lease.externalKey.slice(prefix.length).toLowerCase() !== id.toLowerCase()) return;
  const target = await enrollment(cfg);
  if (!target || target.settings.instance_id !== cfg.instanceId || target.settings.device_id !== cfg.deviceId ||
      target.settings.config?.sync_enabled !== true) return;
  const local = await consent(target.flag);
  if (!local) return;
  return { directory: target.directory,
    // An opted-in installation upgrading from plain v1 must negotiate once,
    // even if the transcript and device settings have not changed.
    revision: statsHash([target.directory, target.settings.revision, local.revision, 'stats_detail_v1']) };
}

const batchSize = 200;
export const statsBudgetMs = 12_000;

// The transcript was independently verified. A stats retry must never replay a
// transcript batch, extend a writer lease, or change the transcript's status.
export async function uploadSessionStats(cfg, id, lease, receipt, collect, request, deadline = Date.now() + statsBudgetMs, checkReceipt) {
  if (!lease || receipt.run_id !== lease.runId || receipt.stats_version !== 1 || !receipt.turns || receipt.session_id !== lease.remoteId ||
      receipt.baseUrl !== cfg.baseUrl || receipt.instance_id !== cfg.instanceId) return;
  const scope = await statsScope(cfg, id, lease);
  if (!scope || scope.revision !== receipt.stats_revision) return;
  const file = join(scope.directory, statsHash([id, lease.remoteId]) + '.json');
  if (cfg.configFile && resolve(file) === resolve(cfg.configFile)) return;
  // Invalid progress can be rebuilt by replaying the idempotent event keys.
  const prior = await json(file, null).catch(error => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  const timing = receipt.stats_timing_version === 1;
  const details = timing && receipt.stats_detail_version === 1;
  if (prior?.complete === true && prior.fingerprint === receipt.fingerprint &&
      (!timing || prior.stats_timing_version === 1) && (!details || prior.stats_detail_version === 1)) return;

  const rollout = await collect();
  if (!rollout || Date.now() >= deadline) return;
  const events = (details && rollout.detailedEvents) || (timing && rollout.timedEvents) || rollout.events;
  if (!events || events.length > maxStatsEvents) return;
  const accepted = new Set(Array.isArray(prior?.accepted) ? prior.accepted : []);
  const hashes = events.map(statsHash);
  const pending = [];
  for (let index = 0; index < events.length; index++) {
    if (!accepted.has(hashes[index])) pending.push(index);
  }

  // Bound work per hook and persist partial progress. A subsequent hook or
  // watcher poll sends only new rows and operations that have since finished.
  try {
    for (let start = 0; start < pending.length;) {
      if ((await statsScope(cfg, id, lease))?.revision !== scope.revision) break;
      const timeout = Math.min(deadline - Date.now(), 6000, Date.parse(lease.expiresAt) - Date.now());
      if (timeout <= 0) break;
      const body = { native_id: id, run_id: lease.runId, fingerprint: receipt.fingerprint,
        events: [] };
      let bytes = Buffer.byteLength(JSON.stringify(body));
      const indices = [];
      while (indices.length < batchSize && start < pending.length) {
        const index = pending[start];
        bytes += Buffer.byteLength(JSON.stringify(events[index])) + (indices.length ? 1 : 0);
        if (bytes > 256 * 1024) break;
        body.events.push(events[index]);
        indices.push(index);
        start++;
      }
      if (!indices.length) break;
      const reply = await call(cfg, 'session-stats', body, request, timeout);
      if (reply?.accepted !== indices.length) break;
      for (const index of indices) accepted.add(hashes[index]);
    }
  } finally {
    const saved = hashes.filter(hash => accepted.has(hash));
    await checkReceipt?.();
    await atomic(file, JSON.stringify({ fingerprint: receipt.fingerprint, complete: saved.length === hashes.length,
      ...(timing && {stats_timing_version: 1}), ...(details && {stats_detail_version: 1}), accepted: saved }));
  }
}
