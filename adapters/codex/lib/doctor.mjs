import { join } from 'node:path';
import { json, VERSION } from './instance.mjs';
import { busyRevision, lifecycleFile } from './lifecycle.mjs';
import { contextReason } from './context-state.mjs';
import { receiptMatches } from './transcript.mjs';
import { repositoryKey } from './launch.mjs';
import { threadTitle } from './task-title.mjs';

// Inspect one local thread without acquiring a lease or starting a sync.
export async function diagnose(cfg,id) {
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || ''))throw Error('INVALID_SESSION_ID');
  const read=name=>json(join(cfg.stateDir,name+'.json'),null);
  const settings=await read('settings');
  const state=await json(lifecycleFile(cfg,id),null);
  const hook=await read(`sessions/${id}`);
  const recovery=await read('recover-workspace');
  const workspace_recovery=!recovery?'off':recovery.instanceId!==settings?.instance_id || recovery.baseUrl!==cfg.baseUrl
    ?'different_connection':await repositoryKey(recovery.cwd)===recovery.projectKey?'enabled':'origin_changed';
  const pid=await json(join(cfg.stateDir,'watch.lock'),null);
  let watcher=false;
  if(Number.isSafeInteger(pid) && pid>0){
    try{process.kill(pid,0);watcher=true;}catch{/* Stale lock. */}
  }
  const bound=state && settings?.instance_id && state.instanceId===settings.instance_id && state.baseUrl===cfg.baseUrl;
  const path=hook?.transcript_path || state?.transcript_path;
  let receipt='unavailable';
  if(bound && state.remoteId && path){
    try{
      const match=await receiptMatches({...cfg,instanceId:settings.instance_id},{session_id:id,transcript_path:path},state.remoteId);
      receipt=match?'matches':'changed_or_missing';
    }catch{receipt='unreadable';}
  }
  let reason = bound && state.contextLoss ? contextReason(state.contextLoss.reason) : null;
  if (bound && state.status === 'active' && !reason) {
    try {
      if (await busyRevision(cfg, id, state.runId) !== state.context?.busyRevision) reason = 'busy';
    } catch { reason = 'invalid'; }
  }
  return {version:VERSION,platform:process.platform,watcher,sync_enabled:settings?.config?.sync_enabled===true,
    workspace_recovery, next_step:!watcher?'start_watcher':!hook?'review_contextshare_hooks':
      !bound?'check_connection':state.status==='blocked'?'review_writer':receipt!=='matches'?'check_sync':null,
    tracked:!!hook,has_title:!!(state?.taskTitle || await threadTitle(cfg,id)),
    lifecycle:state?(bound?state.status:'different_connection'):'unregistered',
    context_reason:reason,
    remote_id:bound?state.remoteId:null,receipt,last_error:bound?state.lastError??null:null};
}
