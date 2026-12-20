import { execFile, spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { atomic, json, load, locked } from './instance.mjs';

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

// An upgrade can finish while Codex is still open or waiting for hook review.
// Start the ordinary enrolled watcher without running or granting trust to hooks.
export async function ensureInstalledWatcher(cfg, version, {
  launch = spawn, alive = stillRunning, sleep = delay, now = () => performance.now(), timeout = 10_000,
} = {}) {
  const target = join(cfg.stateDir, 'watch-version.json');
  const lock = join(cfg.stateDir, 'watch.lock');
  const deadline = now() + timeout;
  async function start() {
    // The preceding handoff may have waited through a device reconfiguration.
    const current = await load(cfg.configFile);
    if (current.stateDir !== cfg.stateDir || current.baseUrl !== cfg.baseUrl ||
        current.codexHome !== cfg.codexHome) return 'superseded';
    const settings = await json(join(cfg.stateDir, 'settings.json'), null);
    if (!settings?.instance_id || !settings.device_id || settings.config?.sync_enabled !== true ||
        settings.purpose !== 'upload' || settings.session_id ||
        !['plugin','helper'].includes(settings.client_type)) return 'inactive';
    let child, exited = false, previous;
    while (now() < deadline) {
      if (await json(target, null) !== version) return 'superseded';
      const owner = await watchOwner(lock);
      if (owner && alive(owner)) {
        // A concurrent hook may win the actual watcher lock. Accept either
        // winner only after the same live owner survives another check.
        if (owner === previous) return 'running';
        previous = owner;
      } else {
        previous = undefined;
        if (exited) return 'failed';
        // A null owner is an incomplete or malformed lock. Only the watcher
        // itself may claim an absent lock or recover one with a stale PID.
        if (!child && owner !== null) {
          const cli = fileURLToPath(new URL('../bin/pcp-instance.mjs', import.meta.url));
          child = launch(process.execPath, [cli, 'watch', '--config', resolve(cfg.configFile)],
            { detached: true, stdio: 'ignore', windowsHide: true });
          child.once('error', () => { exited = true; });
          child.once('exit', () => { exited = true; });
          child.unref();
        }
      }
      await sleep(200);
    }
    return 'pending';
  }
  // Keep installers from launching duplicates in the gap between spawn and
  // lock creation. Do not hold the version-selection lock during startup.
  while (now() < deadline) {
    const result = await locked(join(cfg.stateDir, 'watch-start.lock'), start);
    if (result) return result;
    await sleep(200);
  }
  return 'pending';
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
