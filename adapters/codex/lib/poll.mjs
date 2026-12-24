import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setInterval } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { VERSION, CAPABILITIES, observations, call, json, diagnostic, locked } from './instance.mjs';
import { applyConfig } from './config.mjs';
import { runLifecycle, heartbeatLifecycles } from './lifecycle.mjs';
import { refreshAllActivity } from './bound-presence.mjs';
import { PRESENCE_INTERVAL_MS } from './local-activity.mjs';
import { checkInWithRotation } from './rotation.mjs';
import { refreshLiveSync } from './live-sync.mjs';
import { recoverLaunches } from './discovery.mjs';
const exec = promisify(execFile);

export async function cycle(cfg, request = fetch) {
  return locked(join(cfg.stateDir, 'cycle.lock'), async () => {
    let settings = await json(join(cfg.stateDir, 'settings.json'), null);
    const agentVersion = await exec('codex', ['--version'], { timeout: 5000, windowsHide: true }).then(r => r.stdout.trim().slice(0, 80)).catch(() => 'unknown');
    let report = { protocol: 1, plugin_version: VERSION, agent_version: agentVersion, platform: process.platform,
      capabilities: CAPABILITIES, applied_revision: settings?.revision || 0, config_state: 'pending',
      effective_model: null, ...await observations(cfg) };
    const desired = await checkInWithRotation(cfg, report, request);
    if (!desired.instance_id || !/^[a-zA-Z0-9._-]{1,80}$/.test(desired.device_id || '')) throw Error('INVALID_INSTANCE_IDENTITY');
    cfg.instanceId = desired.instance_id; cfg.deviceId = desired.device_id;
    try { await applyConfig(cfg, desired); settings = desired; }
    catch (e) {
      await diagnostic(cfg, 'CONFIG_FAILED');
      await call(cfg, 'check-in', { ...report, config_state: 'failed', ...await observations(cfg) }, request);
      throw e;
    }
    if (desired.release?.update_available === true) {
      const logs = await json(join(cfg.stateDir, 'diagnostics.json'), []);
      if (logs.at(-1)?.code !== 'UPDATE_AVAILABLE') await diagnostic(cfg, 'UPDATE_AVAILABLE');
    }
    if (settings.config.sync_enabled) {
      const pending = await readdir(join(cfg.stateDir, 'lifecycle')).catch(()=>[]);
      for(const name of pending.filter(n=>/^[a-f0-9-]{36}\.json$/i.test(n))) {
        const state=await json(join(cfg.stateDir,'lifecycle',name),null).catch(()=>null);
        if(state && !state.transcript_path) await runLifecycle(cfg,{session_id:name.slice(0,-5)},request,{poll:true}).catch(()=>{});
      }
      const names = await readdir(join(cfg.stateDir, 'sessions')).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
      for (const name of names.filter(n => /^[a-f0-9-]{36}\.json$/i.test(n))) {
        const hook = await json(join(cfg.stateDir, 'sessions', name),null).catch(()=>null);
        if (hook?.session_id!==name.slice(0,-5)) continue;
        await runLifecycle(cfg, hook, request, {poll:true}).catch(() => {}); // retained session retries next poll
      }
      await recoverLaunches(cfg,desired,request).catch(()=>diagnostic(cfg,'LOCAL_DRIFT'));
    }
    report = { ...report, applied_revision: desired.revision, config_state: 'applied', effective_model: null,
      ...await observations(cfg) };
    await call(cfg, 'check-in', report, request);
    await refreshAllActivity(cfg, request).catch(() => {});
    return desired.config.poll_seconds;
  });
}
export async function watch(cfg) {
  await locked(join(cfg.stateDir, 'watch.lock'), async () => {
    const pending=new Set();
    let live;
    const recording = setInterval(() => {
      // Keep concurrency bounded even when the server is slow.
      live ??= refreshLiveSync(cfg,fetch,{pending}).catch(()=>{}).finally(()=>{ live=undefined; });
    }, PRESENCE_INTERVAL_MS);
    recording.unref();
    const presence = setInterval(() => { void refreshAllActivity(cfg).catch(() => {}); }, PRESENCE_INTERVAL_MS);
    presence.unref();
    const heartbeat = setInterval(() => { void heartbeatLifecycles(cfg).catch(() => {}); }, 20_000);
    heartbeat.unref();
    let interval = 30;
    try {
      while (true) {
        const requested = await json(join(cfg.stateDir, 'watch-version.json'), VERSION);
        if (requested !== VERSION) return;
        try { interval = await cycle(cfg) || interval; }
        catch (error) {
          if ([401,403].includes(error.status)) return; // revoked credentials stop the local poller
          interval = Math.min(300, interval * 2);
        }
        await sleep(interval * 1000 + Math.floor(Math.random() * 3000));
      }
    } finally {
      clearInterval(recording);
      clearInterval(presence);
      clearInterval(heartbeat);
      await live;
    }
  });
}
