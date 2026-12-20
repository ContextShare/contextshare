import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { atomic, json, locked } from './instance.mjs';

async function listMarketplaces(codexHome) {
  const {stdout} = await promisify(execFile)('codex', ['plugin','marketplace','list','--json'],
    { cwd: codexHome, env: { ...process.env, CODEX_HOME: codexHome }, timeout: 5000, windowsHide: true });
  return JSON.parse(stdout).marketplaces;
}

// A cached hook can still run after an explicit rollback. Only a matching
// registration in the current Codex home can advance the requested version.
async function marketplaceVersion(list) {
  const entries = (await list()).filter(entry => entry.name === 'personal-context-protocol');
  if (entries.length !== 1 || !isAbsolute(entries[0].root)) return;
  const root = entries[0].root;
  const market = await json(join(root,'.agents','plugins','marketplace.json'));
  const sources = market.plugins.filter(entry => entry.name === 'contextshare');
  if (market.name !== entries[0].name || sources.length !== 1 ||
      sources[0].source?.source !== 'local' || sources[0].source?.path !== './adapters/codex') return;
  const plugin = await json(join(root,'adapters','codex','.codex-plugin','plugin.json'));
  if (plugin.name === 'contextshare') return plugin.version;
}

export function isUpgrade(version, prior) {
  if (![version,prior].every(v => typeof v === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(v))) return false;
  const next = version.split('.').map(Number), current = prior.split('.').map(Number);
  for (let i=0; i<3; i++) if (next[i] !== current[i]) return next[i] > current[i];
  return false;
}

// Older installers replace the target atomically, even when reselecting the
// same version. Detect that write while the detached hook queries Codex.
async function generation(file) {
  try {
    const info = await stat(file,{bigint:true});
    return [info.dev,info.ino,info.ctimeNs,info.mtimeNs].join('/');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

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
  fromHook = false, list = () => listMarketplaces(cfg.codexHome), marketplaceChanged = false, alive = stillRunning,
  sleep = delay, now = () => performance.now(), onWait = () => {}, timeout = 315_000,
} = {}) {
  const target = join(cfg.stateDir, 'watch-version.json');
  const lock = join(cfg.stateDir, 'watch.lock');
  let expected;
  if (fromHook) {
    const prior = await json(target,null);
    if (prior === version) return 'ready';
    if (prior !== null && !isUpgrade(version,prior)) return 'superseded';
    expected = await generation(target);
    const selected = await marketplaceVersion(list).catch(() => undefined);
    // Preserve unpinned installations without the Codex CLI on PATH.
    if (!selected && prior === null) return 'ready';
    if (selected !== version) return 'superseded';
  }
  // Serialize only the selection. A new installer must be able to supersede a
  // detached process waiting for the old watcher's next polling cycle.
  const selectionLock = join(cfg.stateDir,'watch-selection.lock');
  const claim = () => locked(selectionLock, async () => {
    const prior = await json(target,null);
    const changing = prior == null ? fromHook || marketplaceChanged : prior !== version;
    const owner = changing ? await watchOwner(lock) : undefined;
    if (fromHook && (expected !== await generation(target) ||
        (prior !== null && !isUpgrade(version,prior)))) return {superseded:true};
    await atomic(target,JSON.stringify(version));
    return {owner};
  }).catch(error => {
    // The writer can finish while locked() checks its PID or timestamp.
    if (error.code !== 'ENOENT' || error.path !== selectionLock) throw error;
  });
  let selection = await claim();
  for (let i=0; !selection && !fromHook && i<10; i++) {
    await delay(50);
    selection = await claim();
  }
  if (!selection) return 'pending';
  if (selection.superseded) return 'superseded';
  let {owner} = selection;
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
