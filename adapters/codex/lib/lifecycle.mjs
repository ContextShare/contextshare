import { randomUUID } from 'node:crypto';
import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomic, call, json, locked, diagnostic, load } from './instance.mjs';
import { failureReason, loseContext } from './context-state.mjs';
import { hookSignal, RolloutGrew } from './rollout-reader.mjs';
import { readRollout, receiptMatches, spawnParent, syncTranscript, track, visibleText } from './transcript.mjs';
import { trackActivity } from './bound-presence.mjs';
import { findThreadWriter, writerIsLive } from './local-activity.mjs';
import { windowsWriterEvent } from './windows-presence.mjs';
import { redactSecrets } from './redact.mjs';
import { taskTitle, threadTitle } from './task-title.mjs';
import { nativeTitleGrouping, repositoryKey, workspaceEvidence, workspaceKeys } from './launch.mjs';

const validId=id=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '');
export const lifecycleFile=(cfg,id)=>join(cfg.stateDir,'lifecycle',`${id}.json`);

// A watcher can hold the lifecycle lock for an entire upload. Persist an end
// request separately so even a writer without a /proc handle can be closed.
// Never copy the context grant (or other lifecycle secrets) into this file.
function endFile(cfg, id, state) {
  if (!validId(state?.runId) || !cfg.instanceId || state.instanceId !== cfg.instanceId ||
      state.baseUrl !== cfg.baseUrl || !['starting','active','closing','releasing'].includes(state.status)) return;
  const revision = validId(state.writerRevision) ? '-' + state.writerRevision : '';
  return join(cfg.stateDir, 'pending-ends', id + '-' + state.runId + revision + '.json');
}

async function requestEnd(cfg, hook) {
  const id = hook.session_id, state = await json(lifecycleFile(cfg, id), null);
  const file = endFile(cfg, id, state);
  if (!file || (hook.transcript_path && state.transcript_path && hook.transcript_path !== state.transcript_path)) return;
  const { baseUrl, instanceId, runId, remoteId, owner, writerRevision } = state;
  const intent = { baseUrl, instanceId, runId, remoteId, writerRevision, fd: owner?.fd, path: owner?.path,
    transcript_path: hook.transcript_path ?? state.transcript_path };
  await atomic(file, JSON.stringify(intent));
  return intent;
}

function matchesEnd(state, intent) {
  return intent && intent.baseUrl === state.baseUrl && intent.instanceId === state.instanceId &&
    intent.runId === state.runId && (!intent.remoteId || intent.remoteId === state.remoteId) &&
    intent.writerRevision === state.writerRevision && intent.fd === state.owner?.fd && intent.path === state.owner?.path &&
    (!intent.transcript_path || !state.transcript_path || intent.transcript_path === state.transcript_path);
}

function renewedExpiry(state, result, now) {
  const expiresAt=result?.lease?.expires_at;
  if(state.remoteId && state.externalKey && result?.session_id===state.remoteId && result.external_key===state.externalKey &&
      result.lease?.run_id===state.runId && typeof expiresAt==='string' &&
      Date.parse(expiresAt)>Math.max(now,Date.parse(state.expiresAt)))return expiresAt;
}

// A prompt can time out while another process owns the lifecycle file.
// Signal the missed refresh without touching that writer's file or lock.
// Each run has one private marker. A successful refresh acknowledges its
// value in the new grant so an older request cannot clear a newer signal.
function busyFile(cfg, id, runId) {
  if (!validId(id) || !validId(runId)) throw Error('INVALID_SESSION_ID');
  return join(cfg.stateDir, 'context-busy', id + '-' + runId + '.json');
}

export async function busyRevision(cfg, id, runId) {
  const revision = await json(busyFile(cfg, id, runId), null);
  if (revision !== null && !validId(revision)) throw Error('INVALID_CONTEXT_MARKER');
  return revision ?? undefined;
}

// A watcher can be finishing a large upload when a prompt arrives. Give a
// timed hook up to five seconds at each lock, inside its one network deadline.
// Untimed callers keep the short wait. Never replay an acquired operation.
const briefWait = [0, 50, 150, 300];
const promptWait = [...briefWait, ...Array(18).fill(250)];
export async function withLifecycleLock(cfg, id, wait, operation) {
  const lock = join(cfg.stateDir, 'lifecycle', id + '.lock');
  const signal = wait ? hookSignal(cfg) : undefined;
  let runId;
  for (const ms of !wait ? [0] : signal ? promptWait : briefWait) {
    if (ms) {
      try { await delay(ms, undefined, { signal }); }
      catch (error) { if (signal?.aborted) break; throw error; }
    }
    const result = signal?.aborted ? undefined : await locked(lock, async () => {
      if (signal?.aborted) return;
      return { value: await operation() };
    });
    if (result) return result.value;
    if (wait && !ms) {
      const state = await json(lifecycleFile(cfg, id), null);
      if (state?.status === 'active' && state.baseUrl === cfg.baseUrl && state.instanceId === cfg.instanceId &&
          validId(state.runId)) runId = state.runId;
    }
    if (signal?.aborted) break;
  }
  if (runId) await atomic(busyFile(cfg, id, runId), JSON.stringify(randomUUID()));
}
export function resumeMarker(prompt) {
  const match=/^PCP-RESUME (ses_[\w-]{1,128})(?: (tsk_[\w-]{1,128}|-) ([a-f0-9]{64}))?$/.exec(prompt?.trim());
  if(match)return {source:match[1],parent:match[2]==='-'?undefined:match[2],revision:match[3]};
}

// Native parent hints can arrive after SessionStart. Only accept one consistent
// identity before registration. The server verifies the link and grants the
// child its own scope. Never reinterpret an already bound thread as a spawn.
const parentConflict = () => Object.assign(Error('SESSION_PARENT_CONFLICT'),{code:'SESSION_PARENT_CONFLICT',status:409});
function nativeParent(hook, state, snapshot) {
  const ids=[state.parentNativeId,hook.parent_thread_id,hook.parent_session_id,snapshot?.parent].filter(id=>id!=null);
  if (hook.source?.subagent?.thread_spawn)
    ids.push(spawnParent({id:hook.session_id,source:hook.source}));
  const parent=ids[0];
  if (snapshot?.parentConflict || ids.some(id=>typeof id!=='string' || !validId(id) ||
      id.toLowerCase()===hook.session_id.toLowerCase() || id!==parent) ||
      (parent && !state.parentNativeId && (state.remoteId || state.reopenId || state.resume))) throw parentConflict();
  return parent;
}

export async function metadata(cfg,hook,snapshot,pendingNativeTitle=false) {
  const rollout = hook.transcript_path ? snapshot ?? await readRollout(cfg,hook) : {messages:[]};
  const parent = rollout.parent || hook.parentNativeId;
  const name = rollout.nickname ?? hook.source?.subagent?.thread_spawn?.agent_nickname;
  const nickname = typeof name === 'string' && taskTitle(`Subagent: ${name}`);
  // Preserve old parent-only registrations. An explicitly delegated launch
  // waits for the native name or a title based on the actual assignment.
  const title = taskTitle(hook.task_title) || await threadTitle(cfg, hook.session_id) ||
    (parent ? nickname || (hook.delegated ? undefined : `Subagent ${hook.session_id.slice(-8)}`) : undefined);
  const prompts=rollout.messages.filter(r=>r.role==='user').map(r=>r.content);
  // UserPromptSubmit can arrive before or after this exact input reaches the
  // rollout. Compare the redacted projection, keeping genuine repeated rows.
  const prompt=typeof hook.prompt==='string' && visibleText(hook.prompt);
  if(prompt) {
    const submitted=redactSecrets(prompt).text;
    if(submitted!==prompts.at(-1))prompts.push(submitted);
  }
  const marker=!parent && resumeMarker(prompts[0]);
  if (marker) {
    while(resumeMarker(prompts[0]))prompts.shift();
    return {marker,summary:prompts.length?`Request: ${prompts.at(-1).slice(0,1800)}`:undefined};
  }
  // A label choice can arrive before Codex flushes the first user turn.
  // Only a pending offer proves this native title already had a prompt.
  if(!prompts.length)return {parent,title:hook.task_title || parent || pendingNativeTitle?title:undefined};
  const first=prompts[0].replace(/\s+/g,' ').trim();
  return {parent,title,summary:`Request: ${first.slice(0,1800)}${prompts.length>1?`\nLatest request: ${prompts.at(-1).slice(0,1800)}`:''}`};
}

/** Persist the run before network I/O: retries keep their identity. A new actual
 * session after a completed end gets a new run; Stop and compaction keep it. */
export async function runLifecycle(cfg,hook,request=fetch,options={}) {
  // Do not let an obsolete companion silently turn a ticket into a new task.
  if ([options,hook].some(value=>'launchTicket' in value || 'launch_ticket' in value))
    throw Error('REMOTE_LAUNCH_DISABLED');
  const {poll=false,confirmWriter=writerIsLive,git,recover}=options;
  const id=hook.session_id;if(!validId(id))throw Error('INVALID_SESSION_ID');
  const delegated=Boolean(options.delegated || hook.source==='subagent' || hook.source?.subagent);
  const starting=['SessionStart','UserPromptSubmit'].includes(hook.hook_event_name);
  const ending=hook.hook_event_name==='SessionEnd';
  const requested=ending && await requestEnd(cfg,hook);
  if(ending && !requested)return;
  return withLifecycleLock(cfg,id,starting && !poll && !recover,async()=>{
    const file=lifecycleFile(cfg,id);
    let state=await json(file,null);
    const choice=options.labelChoice;
    if (choice && (!state?.labelOffer || state.status!=='starting' || state.remoteId ||
        state.instanceId!==cfg.instanceId || state.baseUrl!==cfg.baseUrl ||
        state.runId!==choice.runId || state.labelOffer.scope!==choice.scope ||
        state.labelOffer.choice!==undefined || !Number.isInteger(choice.index) ||
        choice.index<0 || choice.index>state.labelOffer.count)) throw Error('INVALID_LABEL_CHOICE');
    // A concurrent hook can close, block or reassign the session between
    // scheduling and this lock. Never start another run from a fast pass.
    if (options.live && (!poll || !state || JSON.stringify(options.live)!==JSON.stringify(state) ||
        hook.transcript_path!==state.transcript_path || state.status!=='active')) return;
    // An explicit first registration after a missed hook may never reopen
    // an existing writer or change the thread's connection.
    if (options.firstRegistration && state) throw Error('EXISTING_LIFECYCLE');
    const pending=endFile(cfg,id,state);
    const intent=requested || (poll && pending && await json(pending,null));
    const close=pending && matchesEnd(state,intent);
    if(ending && !close)return;
    if(recover && (state || !await confirmWriter(recover.owner)))return;
    if(state && (state.baseUrl!==cfg.baseUrl || state.instanceId!==cfg.instanceId)){
      if(poll)return;
      state=null;
    }
    if(poll && ['closed','blocked'].includes(state?.status))return;
    if(!poll && !starting && ['closed','blocked'].includes(state?.status))return;
    const owner=starting ? recover?.owner ?? await findThreadWriter(id) : state?.owner;
    if(!state || (starting && ['closed','blocked'].includes(state.status))) {
      // A closed, successfully bound run already resolved its original
      // handoff. Retain that decision across retries. A copy of the first
      // prompt in the rollout must not restore a retired source after a move.
      const sameThread=state?.externalKey===cfg.deviceId+':codex:'+id;
      const reopenId=state?.status==='closed' && sameThread ? state.remoteId : undefined;
      state={runId:randomUUID(),baseUrl:cfg.baseUrl,instanceId:cfg.instanceId,status:'starting',owner,
        ...(state?.status==='blocked' ? {reconnecting:true} : {}),
        transcript_path:hook.transcript_path,reopenId,resume:state?.resume,seenRevision:state?.seenRevision,seenPreview:state?.seenPreview,
        parentNativeId:sameThread ? state.parentNativeId : undefined,delegated:state?.delegated};
    }
    if(owner && state.owner && owner.fd!==state.owner.fd && await confirmWriter(state.owner))throw Error('LOCAL_SESSION_ALREADY_ACTIVE');
    if(owner)state.owner=owner;
    // A fresh prompt may reuse the same server run on Windows. A delayed
    // SessionEnd from the previous writer must not close that resumed thread.
    if(starting && !poll)state.writerRevision=randomUUID();
    if(starting && !state.remoteId){
      state.projectKey ??= recover?.projectKey ?? await repositoryKey(hook.cwd,git);
      // SessionStart may precede the title. Keep only matching advertised
      // keys for that retry, never a raw cwd or an unadvertised ancestor.
      if (['resume','reconnect','compact'].includes(hook.source)) state.reconnecting=true;
      if (!state.resume && !state.reopenId && !state.reconnecting && hook.cwd!==undefined)
        state.workspaceEvidence=await workspaceEvidence(cfg,hook.cwd);
      if(delegated)state.delegated=true;
    }
    if(close && intent.transcript_path)state.transcript_path=intent.transcript_path;
    else if(hook.transcript_path)state.transcript_path=hook.transcript_path;
    if(hook.task_title && state.status==='starting')state.taskTitle=taskTitle(hook.task_title);
    // Windows has no /proc writer handle. Unknown liveness is not an end event.
    if(state.status!=='releasing' && (close || (poll && state.owner && !await confirmWriter(state.owner))))state.status='closing';
    const current={...hook,parentNativeId:state.parentNativeId,delegated:state.delegated,task_title:state.taskTitle,transcript_path:state.transcript_path};
    const checkChanges=poll && state.status==='active' && (!state.owner || options.live);
    if(checkChanges && !current.transcript_path)return;
    if(recover){
      state.recovered=true;
      await track(cfg,hook);
    }
    // A retry can outlive this enrollment or writer. Compare with the last
    // state we actually wrote, since the new scan may discover compaction or
    // update the in-memory lease before the next write.
    let retried=false, superseded=false, persisted;
    async function checkBinding(force=false) {
      if(!retried && !force)return;
      if(superseded)throw Error('LIFECYCLE_BINDING_CHANGED');
      superseded=true;
      if(cfg.configFile){
        const latest=await load(cfg.configFile), settings=await json(join(cfg.stateDir,'settings.json'),null);
        if(latest.baseUrl!==cfg.baseUrl || latest.stateDir!==cfg.stateDir || latest.codexHome!==cfg.codexHome ||
            latest.token!==cfg.token || settings?.config?.sync_enabled!==true || settings.instance_id!==cfg.instanceId ||
            settings.device_id!==cfg.deviceId)throw Error('LIFECYCLE_BINDING_CHANGED');
      }
      if(JSON.stringify(await json(file,null))!==persisted)throw Error('LIFECYCLE_BINDING_CHANGED');
      superseded=false;
    }
    async function save() {
      if(retried)await checkBinding();
      const next=JSON.stringify(state);
      await atomic(file,next);
      persisted=next;
    }
    // A multi-batch transfer owns this lock, so the periodic watcher cannot
    // publish renewals. Share only an acknowledged extension of this writer.
    // Presence still requires independent evidence of a live native turn.
    async function onHeartbeat(reply) {
      if(state.owner || state.status!=='active')return;
      const expiresAt=renewedExpiry(state,reply,Date.now());
      if(!expiresAt)return;
      const end=endFile(cfg,id,state);
      if(!end || matchesEnd(state,await json(end,null)))return;
      await checkBinding(true);
      hookSignal(cfg)?.throwIfAborted();
      state.expiresAt=expiresAt;
      await save();
    }
    if(!checkChanges)await save();
    else persisted=JSON.stringify(await json(file,null));
    if(close || (pending && starting && !poll))await unlink(pending).catch(()=>{});
    if(recover)await trackActivity(cfg,hook,hook.transcript_path,owner);
    // One shared retry for the initial scan or the post-upload proof. Never
    // repeat lifecycle start or a final release.
    async function retryGrowth(error) {
      if(!(error instanceof RolloutGrew) || retried || (!options.live && (!starting || poll)) || recover ||
          !['starting','active'].includes(state.status) || hookSignal(cfg)?.aborted)throw error;
      retried=true;
      await checkBinding();
      const next=await readRollout(cfg,current,{lease:state,prefix:error.prefix});
      await checkBinding();
      hookSignal(cfg)?.throwIfAborted();
      return next;
    }
    try {
      // Leave idle leases to expire; a changed rollout must reacquire the same run.
      if(checkChanges && await receiptMatches(cfg,current,state.remoteId,{lease:state,request}))return;
      if(state.status==='releasing') {
        await call(cfg,'lifecycle',{native_id:id,run_id:state.runId,action:'end'},request);
        state.status='closed';state.context=null;delete state.lastError;await save();return state;
      }
      if(state.status==='closing' && !current.transcript_path)throw Error('FINAL_SYNC_NOT_CONFIRMED');
      let snapshot=current.transcript_path ? await readRollout(cfg,current,{lease:state}).catch(retryGrowth) : undefined;
      // Poll and Stop may be first to see a compaction. Only a successful
      // prompt delivery acknowledges it in the context receipt.
      if(snapshot?.compaction)state.compaction=snapshot.compaction;
      const native=nativeParent(hook,state,snapshot);
      if(!native && (state.delegated || delegated || snapshot?.needsParent)) {
        if(state.remoteId || state.reopenId || state.resume)throw parentConflict();
        // Keep a watcher, title command or subsequent prompt from registering
        // this child as a root while its native metadata is still pending.
        if(!state.delegated) {
          state.delegated=true;
          await save();
        }
        return {...state,needsParent:true};
      }
      if(native && !state.parentNativeId) {
        current.parentNativeId=state.parentNativeId=native;
        await save();
      }
      const {marker,parent,...meta}=await metadata(cfg,current,snapshot,!!state.labelOffer);
      const submitted=resumeMarker(hook.prompt);
      if(submitted && (submitted.source!==marker?.source ||
          ((state.remoteId || state.reopenId) && state.resume?.source!==submitted.source)))throw Error('FRESH_SESSION_REQUIRED');
      if(marker && !state.remoteId && !state.reopenId && !state.resume){
        state.resume=marker;
        delete state.workspaceEvidence;
        await save();
      }
      // Do not publish an empty thread to older servers that accept placeholders.
      let reconnect=Boolean(state.reconnecting || state.reopenId);
      // A watcher can discover the title before UserPromptSubmit, or
      // race the agent's reply. Both must respect the same short offer.
      // Stop, expiry or lost eligibility resumes ordinary registration.
      const grouping=meta.title && !state.taskTitle && !hook.agent_id && state.status==='starting' &&
        (!state.lastError || state.labelOffer) && (starting || poll || state.labelOffer?.choice!==undefined)
        ? await nativeTitleGrouping(cfg,state,meta.title,choice?.index) : undefined;
      if (!state.remoteId && !state.resume && (!meta.title || state.workspaceEvidence || grouping)) {
        const receipt=await json(join(cfg.stateDir,'receipts',`${id}.json`),null);
        const prior=receipt?.instance_id===cfg.instanceId && receipt?.baseUrl===cfg.baseUrl;
        if (!prior && !meta.title) return {...state,needsTitle:true};
        reconnect ||= prior;
        if (grouping && !reconnect) {
          if (state.labelOffer!==grouping.offer) {
            state.labelOffer=grouping.offer;
            await save();
          }
          if (grouping.labels) return {...state,needsTitle:true,labelOptions:grouping.labels};
          meta.title=grouping.title;
        }
      }
      const scope=state.remoteId?{parent_native_id:state.parentNativeId}:state.resume?{resume_from:state.resume.source,expected_parent:state.resume.parent}:{project_key:state.projectKey,parent_native_id:state.parentNativeId};
      const keys=!state.remoteId && !state.resume && !reconnect ? await workspaceKeys(cfg,state.workspaceEvidence) : undefined;
      if(retried)await checkBinding();
      const start={native_id:id,run_id:state.runId,action:'start',...scope,...meta};
      let result;
      try {
        result=await call(cfg,'lifecycle',{...start,workspace_keys:keys},request);
      } catch (error) {
        // A rolling downgrade may leave an older strict schema behind the
        // check-in. Only a pre-registration validation refusal is replayable.
        if (keys===undefined || error.status!==400 || error.code!=='INVALID_LIFECYCLE_REQUEST') throw error;
        await checkBinding(true);
        hookSignal(cfg)?.throwIfAborted();
        delete state.workspaceEvidence;
        result=await call(cfg,'lifecycle',start,request);
      }
      if((state.delegated && (result.external_key!==cfg.deviceId+':codex:'+id ||
          result.lease?.run_id!==state.runId || !(Date.parse(result.lease.expires_at)>Date.now()))) ||
          (state.remoteId && result.session_id!==state.remoteId) ||
          (state.reopenId && result.session_id!==state.reopenId)) {
        // A lifecycle rebind is terminal for this attempt. Report the precise
        // failure without entering transcript prefix repair.
        throw Object.assign(Error('REMOTE_TRANSCRIPT_MISMATCH'), {code:'REMOTE_TRANSCRIPT_MISMATCH'});
      }
      delete state.reopenId;
      delete state.labelOffer;
      delete state.workspaceEvidence;
      delete state.reconnecting;
      Object.assign(state,{externalKey:result.external_key,remoteId:result.session_id,taskId:result.task_id,expiresAt:result.lease.expires_at});
      if(state.status!=='closing')state.status='active';
      await save();
      if(current.transcript_path) {
        const sync=()=>syncTranscript(cfg,current,request,{...state,force:state.status==='closing'},snapshot,
          {lifecycle:true,onHeartbeat,checkBinding:retried?checkBinding:undefined});
        let receipt;
        try { receipt=await sync(); }
        catch(error) {
          if(state.status==='closing' && error instanceof RolloutGrew)throw Error('FINAL_SYNC_NOT_CONFIRMED');
          snapshot=undefined; // Allow the previous message array to be collected during the rescan.
          snapshot=await retryGrowth(error);
          const next=await metadata(cfg,current,snapshot);
          if(next.parent!==parent || next.marker?.source!==marker?.source || next.marker?.parent!==marker?.parent ||
              next.marker?.revision!==marker?.revision)throw Error('TRANSCRIPT_IDENTITY_MISMATCH');
          if(snapshot.compaction)state.compaction=snapshot.compaction;
          await checkBinding();
          receipt=await sync();
        }
        if(!receipt || (state.status==='closing' && (receipt.run_id!==state.runId || receipt.session_id!==state.remoteId)))throw Error('FINAL_SYNC_NOT_CONFIRMED');
      }
      if(state.status==='closing') {
        state.status='releasing';state.context=null;await save();
        await call(cfg,'lifecycle',{native_id:id,run_id:state.runId,action:'end'},request);
        state.status='closed';state.context=null;
      }
      delete state.lastError;
      await save();
      return state;
    }catch(error){
      if(superseded)throw error;
      if(retried)await checkBinding();
      if(error.code==='TASK_TITLE_REQUIRED')return {...state,needsTitle:true};
      if (!state.remoteId && ['SESSION_PARENT_CONFLICT','SESSION_PARENT_CYCLE'].includes(error.code))
        state.delegated=true;
      // A prompt that failed before manifest loading still invalidates the
      // prior snapshot. Background polling alone cannot dismiss this guard.
      if(starting && !poll && !recover && state.status==='active') {
        error.contextLoss=loseContext(state,failureReason(error),true);
      }
      // A fenced run never starts a new run in the background. A deliberate
      // SessionStart/UserPromptSubmit is required after conflict resolution.
      if(['SESSION_RUN_ENDED','SESSION_LOCKED'].includes(error.code))state.status='blocked';
      const grew=error instanceof RolloutGrew && state.status==='active';
      state.lastError=grew?'SOURCE_CHANGED':['SESSION_RUN_ENDED','SESSION_LOCKED','SESSION_OUTSIDE_CONNECTION_SCOPE',
        'SESSION_READ_ONLY','INSTANCE_CREDENTIAL_REJECTED','SYNC_DISABLED','REMOTE_TRANSCRIPT_MISMATCH',
        'MESSAGE_ID_CONTENT_CONFLICT'].includes(error.code)?error.code:'SYNC_FAILED';
      await save();
      await diagnostic(cfg,grew?'SOURCE_CHANGED':'SYNC_FAILED',id);
      if(grew && poll)return;
      throw error;
    }
  });
}

export async function heartbeatLifecycles(cfg,request=fetch,confirmWriter=writerIsLive,
  {platform=process.platform,now=Date.now}={}) {
  const names=await readdir(join(cfg.stateDir,'lifecycle')).catch(()=>[]);
  await Promise.allSettled(names.filter(n=>n.endsWith('.json')).map(async name=>{
    const id=name.slice(0,-5);if(!validId(id))return;
    await locked(join(cfg.stateDir,'lifecycle',`${id}.lock`),async()=>{
      const file=lifecycleFile(cfg,id);
      const state=await json(file,null);
      if(state?.status!=='active' || state.baseUrl!==cfg.baseUrl || state.instanceId!==cfg.instanceId)return;
      const body={native_id:id,run_id:state.runId,action:'heartbeat'};
      if(platform!=='win32' || state.owner){
        if(await confirmWriter(state.owner))await call(cfg,'lifecycle',body,request,4500);
        return;
      }
      // A delayed check-in can outlast the writer lease. Renew only a
      // still-active writer independently verified by native Windows work.
      // A heartbeat cannot acquire a new lease or start a different run.
      const pending=endFile(cfg,id,state);
      if(!pending || matchesEnd(state,await json(pending,null)))return;
      const writerEventAt=await windowsWriterEvent(cfg,id,state,now());
      if(!writerEventAt)return;
      const result=await call(cfg,'lifecycle',body,request,4500);
      const expiresAt=renewedExpiry(state,result,now());
      if(!expiresAt || matchesEnd(state,await json(pending,null)) ||
          JSON.stringify(await json(file,null))!==JSON.stringify(state))return;
      await atomic(file,JSON.stringify({...state,expiresAt,writerEventAt}));
    });
  }));
}
