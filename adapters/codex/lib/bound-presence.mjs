import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomic, call, json, locked } from './instance.mjs';
import { completedTurn, currentActivity, findThreadWriter, writerIsLive } from './local-activity.mjs';
import { windowsActivity, windowsPresenceDir, windowsPrompt } from './windows-presence.mjs';

const lifecycleEvents = new Set(['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
const presenceDir = (cfg, platform = process.platform) => platform === 'win32' ? windowsPresenceDir(cfg) : cfg.stateDir;
const validId = id => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '');

export async function trackActivity(cfg, hook, transcriptPath, recoveredOwner, { platform = process.platform, now = Date.now } = {}) {
  const id = hook.session_id;
  if (!validId(id) || !lifecycleEvents.has(hook.hook_event_name)) return;
  const dir = presenceDir(cfg, platform);
  const path = join(dir, 'activity', `${id}.json`);
  const previous = await json(path, null);
  const prompt = hook.hook_event_name === 'UserPromptSubmit';
  const changedAt = recoveredOwner ? 0 : now();
  const windows = !recoveredOwner && platform === 'win32' && prompt
    ? await windowsPrompt(cfg, hook, transcriptPath, changedAt).catch(() => undefined)
    : previous?.windows;
  const reset = previous?.windows && (hook.hook_event_name === 'SessionStart' || (prompt && !windows));
  const closing = hook.hook_event_name === 'SessionEnd' || !!reset;
  const owner = windows ? undefined : closing ? previous?.owner : recoveredOwner ?? await findThreadWriter(id) ?? previous?.owner;
  const ack = prompt && await json(join(dir, 'activity-acks', `${id}.json`), null);
  const newRun = !reset && (!previous || previous.closed || hook.hook_event_name === 'SessionStart' ||
    (prompt && (windows || owner?.fd !== previous.owner?.fd || (ack?.ended && ack.run === previous.run))));
  const run = newRun ? randomUUID() : previous.run;
  const completion = await completedTurn(hook, transcriptPath).catch(() => undefined);
  if (completion) {
    const digest = createHash('sha256').update(completion).digest('hex');
    await atomic(join(cfg.stateDir, 'completions', id, `${digest}.json`), JSON.stringify(completion));
  }
  if (!owner && !completion && !windows && !reset) return;
  if (windows?.turn && completion && windows.turn !== completion) return;
  // Discovery synthesizes SessionStart after the turn may already have begun.
  // Only a real hook should take precedence over earlier rollout markers.
  const activity = recoveredOwner ? await currentActivity(transcriptPath, 'idle', changedAt) : prompt ? 'working' : 'idle';
  await atomic(path, JSON.stringify({ owner, run, closed: closing, changedAt, activity, windows }));
}

export async function refreshActivity(cfg, id, settings, request = fetch, dependencies = {}) {
  if (!validId(id)) return;
  const confirmWriter = dependencies.writerIsLive ?? writerIsLive;
  const dir = presenceDir(cfg, dependencies.platform);
  const path = join(dir, 'activity', `${id}.json`);
  // Share the lock and completion queue across versions while retaining
  // delivery of pre-upgrade completion IDs. Never import their lease acks.
  return locked(join(cfg.stateDir, 'activity', `${id}.lock`), async () => {
    const activity = await json(path, null) ??
      (dir !== cfg.stateDir ? { closed: true, run: null } : null);
    if (!activity) return;
    const sentPath = join(dir, 'activity-acks', `${id}.json`);
    const previous = await json(sentPath, null);
    const acknowledged = previous?.run === activity.run && previous.baseUrl === cfg.baseUrl && previous.instanceId === settings.instance_id;
    const completionDir = join(cfg.stateDir, 'completions', id);
    const names = (await readdir(completionDir).catch(() => [])).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).slice(0, 32);
    const completions = await Promise.all(names.map(name => json(join(completionDir, name))));
    let lease, sourceFingerprint, windows, hook;
    const open = !activity.closed && !(acknowledged && previous.ended);
    const prior = acknowledged ? previous.windows : null;
    if (open && activity.windows && (dependencies.platform ?? process.platform) === 'win32' &&
        prior?.status !== 'idle') {
      hook = await json(join(cfg.stateDir, 'sessions', `${id}.json`), null);
      windows = await windowsActivity(cfg, id, settings, activity, hook, prior,
        (dependencies.now ?? Date.now)()).catch(() => undefined);
    }
    const live = open && (activity.windows ? ['working', 'idle'].includes(windows?.status) : await confirmWriter(activity.owner));
    // A quiet close never reuses the closed server lease. Reserve its
    // successor in the local ack so retrying a later start is idempotent.
    const suspended = prior?.status === 'quiet';
    const run = prior?.presenceRun ?? activity.run;
    if (suspended && windows?.status !== 'working') {
      if (!previous.ended && windows?.status !== 'quiet') {
        await atomic(sentPath, JSON.stringify({ ...previous, ended: true }));
      }
    } else if (!live && acknowledged && !previous.ended) {
      lease = { run, start: false, state: 'closed' };
    } else if (live) {
      hook ??= await json(join(cfg.stateDir, 'sessions', `${id}.json`), null);
      const changedAt = activity.changedAt ?? (await stat(path)).mtimeMs;
      const status = windows?.status ?? await currentActivity(hook?.transcript_path, activity.activity, changedAt);
      const receipt = await json(join(cfg.stateDir, 'receipts', `${id}.json`), null);
      if (hook && receipt?.baseUrl === cfg.baseUrl && receipt.instance_id === settings.instance_id &&
          (!windows || (receipt.run_id === windows.writer && receipt.session_id === windows.session))) {
        const bytes = await readFile(hook.transcript_path).catch(() => null);
        if (bytes && createHash('sha256').update(bytes).digest('hex') === receipt.fingerprint) sourceFingerprint = receipt.fingerprint;
      }
      lease = { run, start: !acknowledged || suspended, state: sourceFingerprint ? 'synced' : 'unsynced', activity: status };
    }
    if (!lease && !completions.length) return;
    const result = await call(cfg, 'presence', { native_id: id, lease, completions, source_fingerprint: sourceFingerprint }, request, 4500);
    if (lease) await atomic(sentPath, JSON.stringify({ run: activity.run, baseUrl: cfg.baseUrl, instanceId: settings.instance_id,
      ended: !result.lease_accepted || (lease.state === 'closed' && windows?.status !== 'quiet'),
      windows: windows && { ...windows, presenceRun: windows.status === 'quiet' ? randomUUID() : run },
    }));
    await Promise.all(names.map(name => unlink(join(completionDir, name)).catch(() => {})));
  });
}

export async function refreshAllActivity(cfg, request = fetch, dependencies = {}) {
  const settings = await json(join(cfg.stateDir, 'settings.json'), null);
  if (!settings?.config?.sync_enabled) return;
  const dirs = new Set([cfg.stateDir, presenceDir(cfg, dependencies.platform)]);
  const ids = new Set();
  for (const dir of dirs) {
    const names = await readdir(join(dir, 'activity')).catch(() => []);
    for (const name of names) if (name.endsWith('.json')) ids.add(name.slice(0, -5));
  }
  await Promise.allSettled([...ids].map(id => refreshActivity(cfg, id, settings, request, dependencies)));
}
