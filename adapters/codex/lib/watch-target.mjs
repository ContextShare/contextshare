import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomic, json } from './instance.mjs';

async function watchOwner(file) {
  let value;
  try { value = await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  // The lock exists briefly before its owner writes a PID. Never issue a
  // process-group or malformed PID probe, or remove a lock from the installer.
  if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 0x7fffffff) return null;
  return Number(value);
}

function stillRunning(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

// The detached watcher can outlive the editor. Its previous version checks
// watch-version.json between cycles (up to 300s plus jitter). A watcher from
// the next hook would give up immediately if that lock were still occupied.
export async function selectWatchTarget(cfg, version, {
  platform = process.platform, marketplaceChanged = false, alive = stillRunning,
  sleep = delay, now = () => performance.now(), onWait = () => {}, timeout = 315_000,
} = {}) {
  const target = join(cfg.stateDir, 'watch-version.json');
  const lock = join(cfg.stateDir, 'watch.lock');
  const prior = platform === 'win32' ? await json(target, null) : version;
  const changing = prior == null ? marketplaceChanged : prior !== version;
  let owner = changing ? await watchOwner(lock) : undefined;
  await atomic(target, JSON.stringify(version));
  if (owner === undefined) return 'ready';

  const start = now();
  let announced = false;
  for (;;) {
    if (await json(target, null) !== version) return 'superseded';
    const held = await watchOwner(lock);
    if (held === undefined || (held && owner && held !== owner)) return 'ready';
    if (held) {
      owner ??= held;
      if (!alive(held)) return 'ready';
    }
    const elapsed = now() - start;
    if (elapsed >= timeout || (!held && elapsed >= 2_000)) return 'pending';
    if (!announced) { onWait(); announced = true; }
    await sleep(Math.min(1_000, timeout - elapsed));
  }
}
