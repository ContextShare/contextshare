import { join } from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import { json, load } from './instance.mjs';
import { lifecycleFile, runLifecycle } from './lifecycle.mjs';
import { source } from './rollout-reader.mjs';
import { writerIsLive } from './local-activity.mjs';

const native = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i;
const current = (cfg,settings) => cfg.instanceId && cfg.deviceId &&
  settings?.instance_id===cfg.instanceId && settings.device_id===cfg.deviceId &&
  settings.purpose==='upload' && settings.config?.sync_enabled===true &&
  (!settings.credential_expires_at || Date.parse(settings.credential_expires_at)>Date.now());

// A fast pass is independent of check-in, history retries and presence.
// Only changed files belonging to already registered, active runs qualify.
// Size is only a scheduling hint (Windows mtime can remain stale). The
// ordinary lifecycle rechecks the complete source and the server receipt.
export async function refreshLiveSync(cfg, request=fetch, {pending=new Set(), now=Date.now}={}) {
  const readSettings=()=>json(join(cfg.stateDir,'settings.json'),null);
  const settings=await readSettings();
  if (!current(cfg,settings)) return;
  const names=await readdir(join(cfg.stateDir,'sessions')).catch(()=>[]);
  const candidates=[];
  for (const name of names) {
    if (!native.test(name)) continue;
    const id=name.slice(0,-5);
    if (pending.has(id)) continue;
    try {
      const state=await json(lifecycleFile(cfg,id),null);
      if (state?.status!=='active' || !state.remoteId || !state.runId ||
          state.baseUrl!==cfg.baseUrl || state.instanceId!==cfg.instanceId ||
          state.externalKey!==cfg.deviceId+':codex:'+id ||
          (settings.session_id && settings.session_id!==state.remoteId) ||
          (state.owner && !await writerIsLive(state.owner))) continue;
      const hook=await json(join(cfg.stateDir,'sessions',name));
      if (hook.session_id!==id || !hook.transcript_path || hook.transcript_path!==state.transcript_path) continue;
      const path=await source(cfg,hook);
      const receipt=await json(join(cfg.stateDir,'receipts',name),null);
      if (receipt && (receipt.instance_id!==cfg.instanceId || receipt.baseUrl!==cfg.baseUrl ||
          receipt.session_id!==state.remoteId || (receipt.run_id && receipt.run_id!==state.runId))) continue;
      const size=(await stat(path)).size;
      if (!size || size===receipt?.bytes) continue;
      // Prioritize a new append. Persistent historical errors remain on
      // the normal retry schedule without monopolizing the live pass.
      if (state.lastError && state.lastError!=='SOURCE_CHANGED' && !(Date.parse(state.expiresAt)>now())) continue;
      candidates.push({id,hook,state});
    } catch { /* A stale registration must never block another writer. */ }
  }
  const jobs=candidates.values();
  async function worker() {
    for (const {id,hook,state} of jobs) {
      if (pending.has(id)) continue;
      pending.add(id);
      try {
        const verify=async()=>{
          const currentSettings=await readSettings();
          if (!current(cfg,currentSettings) || (currentSettings.session_id && currentSettings.session_id!==state.remoteId))
            throw Error('LIFECYCLE_BINDING_CHANGED');
          if (cfg.configFile) {
            const fresh=await load(cfg.configFile);
            if (fresh.token!==cfg.token || fresh.baseUrl!==cfg.baseUrl || fresh.stateDir!==cfg.stateDir ||
                fresh.codexHome!==cfg.codexHome) throw Error('LIFECYCLE_BINDING_CHANGED');
          }
        };
        await verify();
        await runLifecycle(cfg,hook,async (...args)=>{
          await verify();
          return request(...args);
        },{poll:true,live:state});
      } catch { /* Lifecycle diagnostics are persisted and retried on the next pass. */ }
      finally { pending.delete(id); }
    }
  }
  await Promise.all(Array.from({length:Math.min(3,candidates.length)},worker));
}
