import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLifecycle,lifecycleFile,withLifecycleLock } from './lib/lifecycle.mjs';
import { refreshContext,hookContext,readBoundContext } from './lib/context.mjs';
import { failedHook } from './hooks/instance-hook.mjs';
import { parseTranscript } from './lib/transcript.mjs';
import { configureStats } from './lib/stats-sync.mjs';
import { diagnose } from './lib/doctor.mjs';
import { atomic, json, locked, observations } from './lib/instance.mjs';
const id='01a23d4e-3900-75b1-a4b1-98cfb79a3aef';
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'pcp-life-'));
  const cfg={stateDir:join(root,'state'),codexHome:join(root,'codex'),baseUrl:'http://localhost:3000',instanceId:'pin_test',deviceId:'test',token:'pcpi_'+'a'.repeat(64)};
  const hook={session_id:id,hook_event_name:'SessionStart'};
  const calls=[];
  const request=async(url,opts)=>{
    const body=opts.body?JSON.parse(opts.body):{};calls.push({url,body});
    if(url.endsWith('/lifecycle'))return Response.json({session_id:'ses_home',task_id:'task_home',external_key:'test:codex:'+id,lease:{expires_at:new Date(Date.now()+65000).toISOString()}});
    if(url.endsWith('/context-grants'))return Response.json({enabled:true,access_token:'pcpc_'+'b'.repeat(64),expires_at:new Date(Date.now()+600000).toISOString()});
    if(url.endsWith('/context'))return Response.json({home_session_id:'ses_home',task_id:'task_home',revision:'rev',briefs:[{title:'Parent',description:'Use bounded reads'}],siblings:[],sources:[]});
    return Response.json({session_id:'ses_home',external_key:'test:codex:'+id,verified:!!body.expected_ids,sync:{state:'synced',source_fingerprint:body.fingerprint}});
  };
  async function transcript(){
    await mkdir(join(cfg.codexHome,'sessions'),{recursive:true});hook.transcript_path=join(cfg.codexHome,'sessions',`rollout-${id}.jsonl`);
    await writeFile(hook.transcript_path,[{type:'session_meta',payload:{id}},{type:'response_item',timestamp:'2026-12-08T12:00:00Z',payload:{type:'message',role:'user',content:'Fix task names'}}].map(JSON.stringify).join('\n')+'\n');
  }
  return {cfg,hook,calls,request,transcript};
}
test('a slow multi-batch upload persists same-writer renewals while it owns the lifecycle lock',async()=>{
  const {cfg,hook,request,transcript}=await fixture();
  await transcript();
  hook.task_title='Batch heartbeat';
  for(let i=1;i<42;i++)await appendFile(hook.transcript_path,JSON.stringify({
    type:'response_item',payload:{type:'message',role:'assistant',content:'Step '+i},
  })+'\n');
  const expires=[], observed=[];
  const transfer=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if(body.action==='heartbeat'){
      const expires_at=new Date(Date.now()+65000+20000*(expires.length+1)).toISOString();
      expires.push(expires_at);
      return Response.json({session_id:'ses_home',external_key:'test:codex:'+id,lease:{run_id:body.run_id,expires_at}});
    }
    if(body.messages?.length){
      const writer=await json(lifecycleFile(cfg,id));
      assert.equal(writer.runId,body.run_id);
      observed.push(writer.expiresAt);
    }
    return request(url,opts);
  };
  const state=await runLifecycle(cfg,hook,transfer);
  assert.equal(expires.length,3);
  assert.deepEqual(observed,expires);
  assert.equal(state.expiresAt,expires.at(-1));
  assert.equal((await json(lifecycleFile(cfg,id))).expiresAt,expires.at(-1));
});

test('a transfer heartbeat cannot replace a writer or extend an unrelated lease',async()=>{
  for(const reason of ['session','run','key','stale','replaced','ending']){
    const {cfg,hook,request,transcript}=await fixture();
    await transcript();
    hook.task_title='Bound heartbeat';
    let original, replacement;
    const transfer=async(url,opts)=>{
      const body=JSON.parse(opts.body);
      if(body.action==='heartbeat'){
        original=await json(lifecycleFile(cfg,id));
        if(reason==='replaced'){
          replacement={...original,runId:'01a26797-4086-7f02-919f-aa29fb245141'};
          await atomic(lifecycleFile(cfg,id),JSON.stringify(replacement));
        }
        if(reason==='ending')await atomic(join(cfg.stateDir,'pending-ends',
          id+'-'+original.runId+'-'+original.writerRevision+'.json'),JSON.stringify(original));
        return Response.json({session_id:reason==='session'?'ses_other':'ses_home',
          external_key:reason==='key'?'elsewhere':'test:codex:'+id,
          lease:{run_id:reason==='run'?'other':body.run_id,
            expires_at:new Date(Date.now()+(reason==='stale'?1000:90000)).toISOString()}});
      }
      if(body.messages?.length)assert.notEqual(reason,'replaced');
      return request(url,opts);
    };
    if(reason==='replaced'){
      await assert.rejects(runLifecycle(cfg,hook,transfer),/LIFECYCLE_BINDING_CHANGED/);
      assert.deepEqual(await json(lifecycleFile(cfg,id)),replacement);
    }else{
      const state=await runLifecycle(cfg,hook,transfer);
      assert.equal(state.expiresAt,original.expiresAt,reason);
    }
  }
});

test('a failed prompt sync drops the grant under the lifecycle lock until a verified refresh', async () => {
  const {cfg,hook,request,transcript}=await fixture();
  await transcript();
  hook.task_title='Recover a failed prompt';
  await runLifecycle(cfg,hook,request);
  await refreshContext(cfg,id,request);
  hook.hook_event_name='UserPromptSubmit';
  await appendFile(hook.transcript_path,JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:'Continue'}})+'\n');
  const offline=(url,opts)=>url.endsWith('/sync') ? Response.json({code:'private server details'},{status:503}) : request(url,opts);
  await assert.rejects(runLifecycle(cfg,hook,offline), error=>{
    const output=failedHook(hook,error);
    assert.match(output.systemMessage,/retry/);
    assert.match(output.hookSpecificOutput.additionalContext,/Do not use inherited goals/);
    assert.doesNotMatch(JSON.stringify(output),/private server details|pcpc_|pcpi_/);
    return true;
  });
  const state=JSON.parse(await readFile(lifecycleFile(cfg,id),'utf8'));
  assert.equal(state.context,null);
  assert.equal(state.contextLoss.reason,'temporary');
  await runLifecycle(cfg,hook,request);
  await assert.rejects(readBoundContext(cfg,id,'/api/v1/agent/context',request),/CONTEXT_TEMPORARY/);
  assert.equal((await refreshContext(cfg,id,request)).revision,'rev');
  assert.equal(JSON.parse(await readFile(lifecycleFile(cfg,id),'utf8')).contextLoss,undefined);
});

async function activeRollout() {
  const f=await fixture();
  const {cfg,hook,request,calls}=f;
  await f.transcript();
  hook.task_title='Retry active upload';
  f.first=await runLifecycle(cfg,hook,request);
  await refreshContext(cfg,id,request);
  hook.hook_event_name='UserPromptSubmit';
  f.local=()=>json(lifecycleFile(cfg,id));
  f.receipt=()=>json(join(cfg.stateDir,'receipts',id+'.json'));
  f.append=content=>appendFile(hook.transcript_path,JSON.stringify({
    type:'response_item',payload:{type:'message',role:'assistant',content},
  })+'\n');
  f.duringProof=change=>async(url,opts)=>{
    const reply=await request(url,opts);
    if(calls.at(-1).body.expected_ids)await change();
    return reply;
  };
  await f.append('Ready for verification');
  calls.length=0;
  return f;
}

test('an active poll keeps an append pending without reporting a failed sync or dropping the grant',async()=>{
  const f=await activeRollout();
  const {cfg,calls,request}=f, before=await f.receipt(), grant=(await f.local()).context;
  const poll=send=>runLifecycle(cfg,{session_id:id},send,{poll:true});
  assert.equal(await poll(f.duringProof(()=>f.append('Late bytes'))),undefined);
  const pending=await f.local();
  assert.equal(pending.lastError,'SOURCE_CHANGED');
  assert.equal(pending.status,'active');
  assert.deepEqual(pending.context,grant);
  assert.deepEqual(await f.receipt(),before);
  assert.equal((await observations(cfg)).sync_pending,1);
  assert.deepEqual((await json(join(cfg.stateDir,'diagnostics.json'))).map(row=>row.code),
    ['SYNC_CONFIRMED','SOURCE_CHANGED']);
  assert.deepEqual(calls.at(-1).body.messages,[]);
  assert.equal(calls.at(-1).body.expected_ids,undefined);
  assert.equal((await poll(request)).runId,f.first.runId);
  assert.equal((await f.receipt()).turns,3);
  assert.equal((await f.local()).lastError,undefined);
  assert.equal((await observations(cfg)).sync_pending,0);
});

test('one prompt retry checks the complete snapshot and compaction under the original start',async()=>{
  const f=await activeRollout();
  const {cfg,hook,calls,request}=f;
  let attempts=0;
  const stamp='2026-12-08T13:15:00Z';
  const state=await runLifecycle(cfg,hook,f.duringProof(async()=>{
    if(++attempts!==1)return;
    await appendFile(hook.transcript_path,JSON.stringify({type:'compacted',timestamp:stamp,payload:{message:'private-summary'}})+'\n');
    await f.append('Late message');
  }));
  assert.equal(state.runId,f.first.runId);
  assert.equal(state.compaction,'3:'+Date.parse(stamp));
  assert.equal((await f.local()).compaction,state.compaction);
  assert.equal(calls.filter(c=>c.body.action==='start').length,1);
  assert.deepEqual(calls.flatMap(c=>c.body.expected_ids?[c.body.expected_ids.length]:[]),[2,3]);
  assert.ok(calls.every(c=>c.body.run_id===state.runId));
  assert.ok(!JSON.stringify(calls).includes('private-summary'));
  assert.equal((await f.receipt()).turns,3);
  assert.equal((await refreshContext(cfg,id,request,{session:state})).revision,'rev');
  assert.equal((await f.local()).context.compaction,state.compaction);
});

test('a cached proof is rechecked after start and cannot follow a different destination',async()=>{
  const f=await activeRollout();
  const {cfg,hook,calls,request}=f;
  await runLifecycle(cfg,hook,request);
  calls.length=0;
  const race=async(url,opts)=>{
    const reply=await request(url,opts);
    if(calls.at(-1).body.action==='start')await f.append('After the cached proof');
    return reply;
  };
  const state=await runLifecycle(cfg,hook,race);
  assert.equal(state.remoteId,f.first.remoteId);
  assert.equal(calls.filter(c=>c.body.action==='start').length,1);
  assert.deepEqual(calls.flatMap(c=>c.body.expected_ids?[c.body.expected_ids.length]:[]),[3]);
  assert.equal((await f.receipt()).turns,3);
  calls.length=0;
  await assert.rejects(runLifecycle(cfg,hook,async(url,opts)=>{
    const result=await (await request(url,opts)).json();
    return Response.json({...result,session_id:'ses_changed'});
  }),/REMOTE_TRANSCRIPT_MISMATCH/);
  assert.equal(calls.length,1);
  assert.equal((await f.local()).remoteId,f.first.remoteId);
  assert.equal((await f.local()).context,null);
});

test('repeated appends and an expired budget withhold context until a later successful prompt refresh',async()=>{
  for(const expired of [false,true]){
    const f=await activeRollout();
    const {cfg,hook,calls,request}=f, before=await f.receipt();
    const clock=new AbortController();
    cfg.hookDeadline=clock.signal;
    const race=f.duringProof(async()=>{
      await f.append('Another append');
      if(expired)clock.abort();
    });
    await assert.rejects(runLifecycle(cfg,hook,race),expired?{name:'AbortError'}:/SOURCE_CHANGED/);
    if(expired)assert.ok(calls.at(-1).body.expected_ids);
    assert.equal(calls.filter(c=>c.body.action==='start').length,1);
    assert.equal(calls.filter(c=>c.body.expected_ids).length,expired?1:2);
    assert.deepEqual(await f.receipt(),before);
    assert.equal((await f.local()).context,null);
    assert.equal((await f.local()).contextLoss.reason,'temporary');
    delete cfg.hookDeadline;
    await runLifecycle(cfg,{session_id:id},request,{poll:true});
    await assert.rejects(readBoundContext(cfg,id,'/api/v1/agent/context',request),/CONTEXT_TEMPORARY/);
    await refreshContext(cfg,id,request);
    assert.equal((await f.local()).contextLoss,undefined);
  }
});

test('a busy sync lock, a changed prefix and a server error cannot authorize an append retry',async()=>{
  for(const mode of ['busy','rewrite','server']){
    const f=await activeRollout();
    const {cfg,hook,calls,request}=f, before=await f.receipt();
    if(mode==='busy'){
      await locked(join(cfg.stateDir,id+'.lock'),()=>assert.rejects(runLifecycle(cfg,hook,request),/FINAL_SYNC_NOT_CONFIRMED/));
      assert.equal(calls.length,1);
    } else if(mode==='rewrite'){
      const race=f.duringProof(async()=>{
        const text=await readFile(hook.transcript_path,'utf8');
        await writeFile(hook.transcript_path,text.replace('Fix task names','Rewritten request with longer content'));
      });
      await assert.rejects(runLifecycle(cfg,hook,race),/TRANSCRIPT_PREFIX_MISMATCH/);
      assert.equal(calls.filter(c=>c.body.expected_ids).length,1);
    } else {
      let syncs=0;
      const denied=(url,opts)=>{
        if(!url.endsWith('/sync'))return request(url,opts);
        syncs++;
        return Response.json({code:'SOURCE_CHANGED'},{status:409});
      };
      await assert.rejects(runLifecycle(cfg,hook,denied),/HTTP_409/);
      assert.equal(syncs,1);
    }
    assert.deepEqual(await f.receipt(),before);
    assert.equal((await f.local()).context,null);
    assert.equal((await f.local()).lastError,'SYNC_FAILED');
  }
});

test('an append cannot carry a prompt retry into a replacement run',async()=>{
  const f=await activeRollout();
  const {cfg,hook,calls}=f;
  const replacement={...await f.local(),runId:'01a26797-4086-7f02-919f-aa29fb245141',context:null};
  const race=f.duringProof(async()=>{
    await f.append('New writer');
    await atomic(lifecycleFile(cfg,id),JSON.stringify(replacement));
  });
  await assert.rejects(runLifecycle(cfg,hook,race),/LIFECYCLE_BINDING_CHANGED/);
  assert.deepEqual(await f.local(),replacement);
  assert.equal(calls.filter(c=>c.body.expected_ids).length,1);
});

test('replacement during a retried proof preserves the new writer, grant and receipt on success or failure',async()=>{
  for(const failed of [false,true]){
    const f=await activeRollout();
    const {cfg,hook,calls,request}=f;
    const replacement={...await f.local(),runId:'01a26797-4086-7f02-919f-aa29fb245141',
      context:{access_token:'replacement-only'},lastError:'NEW_WRITER'};
    const receipt={...await f.receipt(),run_id:replacement.runId};
    let proofs=0;
    const race=async(url,opts)=>{
      const reply=await request(url,opts);
      if(!calls.at(-1).body.expected_ids)return reply;
      if(++proofs===1){
        await appendFile(hook.transcript_path,JSON.stringify({type:'compacted',timestamp:'2026-12-08T13:15:00Z'})+'\n');
        await f.append('Retry this append');
      }else{
        await atomic(lifecycleFile(cfg,id),JSON.stringify(replacement));
        await atomic(join(cfg.stateDir,'receipts',id+'.json'),JSON.stringify(receipt));
        if(failed)return Response.json({code:'SESSION_LOCKED'},{status:409});
      }
      return reply;
    };
    await assert.rejects(runLifecycle(cfg,hook,race),/LIFECYCLE_BINDING_CHANGED/);
    assert.equal(proofs,2);
    assert.equal(calls.filter(c=>c.body.action==='start').length,1);
    assert.ok(calls.at(-1).body.expected_ids);
    assert.deepEqual(await f.local(),replacement);
    assert.deepEqual(await f.receipt(),receipt);
    assert.ok(!JSON.stringify(calls).includes('replacement-only'));
  }
});

test('a credential rotation during a retried proof prevents publication and leaves enrollment intact',async()=>{
  const f=await activeRollout();
  const {cfg,hook,calls}=f, before=await f.receipt();
  cfg.configFile=join(cfg.stateDir,'instance.json');
  await atomic(cfg.configFile,JSON.stringify(cfg));
  await atomic(join(cfg.stateDir,'settings.json'),JSON.stringify({
    config:{sync_enabled:true},instance_id:cfg.instanceId,device_id:cfg.deviceId,
  }));
  const rotated={...cfg,token:'pcpi_'+'c'.repeat(64)};
  let expected, proofs=0;
  const race=f.duringProof(async()=>{
    if(++proofs===1)return f.append('One more change');
    expected=await f.local();
    await atomic(cfg.configFile,JSON.stringify(rotated));
  });
  await assert.rejects(runLifecycle(cfg,hook,race),/LIFECYCLE_BINDING_CHANGED/);
  assert.equal(proofs,2);
  assert.ok(calls.at(-1).body.expected_ids);
  assert.deepEqual(await f.local(),expected);
  assert.deepEqual(await f.receipt(),before);
  assert.deepEqual(await json(cfg.configFile),rotated);
});

test('a replacement during the retry heartbeat stops the next batch and proof',async()=>{
  const f=await activeRollout();
  const {cfg,hook,calls,request}=f, before=await f.receipt();
  const replacement={...await f.local(),runId:'01a26797-4086-7f02-919f-aa29fb245141',context:null};
  let proofs=0;
  const race=async(url,opts)=>{
    const reply=await request(url,opts);
    const {body}=calls.at(-1);
    if(body.expected_ids && ++proofs===1)await f.append('Keep this local after replacement');
    if(body.action==='heartbeat' && proofs===1)await atomic(lifecycleFile(cfg,id),JSON.stringify(replacement));
    return reply;
  };
  await assert.rejects(runLifecycle(cfg,hook,race),/LIFECYCLE_BINDING_CHANGED/);
  assert.equal(calls.at(-1).body.action,'heartbeat');
  assert.equal(proofs,1);
  assert.ok(!JSON.stringify(calls).includes('Keep this local after replacement'));
  assert.deepEqual(await f.local(),replacement);
  assert.deepEqual(await f.receipt(),before);
});

test('a late Stats downgrade cannot overwrite a replacement receipt during a retry',async()=>{
  for(const code of ['STATS_UNVERIFIED','STATS_DISABLED','INVALID_SESSION_STATS']){
    const f=await activeRollout();
    const {cfg,hook,calls,request}=f;
    await atomic(join(cfg.stateDir,'settings.json'),JSON.stringify({
      config:{sync_enabled:true},instance_id:cfg.instanceId,device_id:cfg.deviceId,
      session_id:null,client_type:'plugin',purpose:'upload',revision:1,
    }));
    await configureStats(cfg,'on');
    const replacement={...await f.local(),runId:'01a26797-4086-7f02-919f-aa29fb245141',context:null};
    const receipt={...await f.receipt(),run_id:replacement.runId};
    let proofs=0;
    const race=async(url,opts)=>{
      const reply=await request(url,opts);
      if(calls.at(-1).body.expected_ids){
        if(++proofs===1)await f.append('Retry with Stats');
        return Response.json({...await reply.json(),stats_version:1,stats_timing_version:1});
      }
      if(url.endsWith('/session-stats')){
        await atomic(lifecycleFile(cfg,id),JSON.stringify(replacement));
        await atomic(join(cfg.stateDir,'receipts',id+'.json'),JSON.stringify(receipt));
        return Response.json({code},{status:code==='INVALID_SESSION_STATS'?400:409});
      }
      return reply;
    };
    await assert.rejects(runLifecycle(cfg,hook,race),/LIFECYCLE_BINDING_CHANGED/);
    assert.equal(proofs,2);
    assert.ok(calls.at(-1).url.endsWith('/session-stats'));
    assert.deepEqual(await f.local(),replacement);
    assert.deepEqual(await f.receipt(),receipt);
  }
});

test('failed startup and prompt hooks retain writer and resume guidance without leaking error details', () => {
  for (const event of ['SessionStart','UserPromptSubmit']) {
    const payload={hook_event_name:event,session_id:id};
    const error=Error('private diagnostics');
    const guard=failedHook(payload,error);
    assert.equal(guard.hookSpecificOutput.hookEventName,event);
    assert.match(guard.hookSpecificOutput.additionalContext,/Do not use inherited goals/);
    assert.doesNotMatch(JSON.stringify(guard),/private diagnostics/);
    const resume=failedHook({...payload,prompt:'PCP-RESUME ses_source'},error);
    assert.match(resume.systemMessage,/resume incomplete/);
    assert.deepEqual(resume.hookSpecificOutput,guard.hookSpecificOutput);
    const locked=failedHook(payload,Object.assign(error,{code:'SESSION_LOCKED'}));
    assert.match(locked.systemMessage,/writer lock/);
    assert.deepEqual(locked.hookSpecificOutput,guard.hookSpecificOutput);
  }
  assert.equal(failedHook({hook_event_name:'Stop'},Error('offline')),undefined);
});

test('bounded contention retry never replays a lifecycle operation that returned no value',async()=>{
  const {cfg}=await fixture();
  let count=0;
  const value=await withLifecycleLock(cfg,id,true,async()=>{count++;});
  assert.equal(value,undefined);
  assert.equal(count,1);
});
test('retired tickets cannot register or track a session, even on retry',async()=>{
  const {cfg,hook,calls,request,transcript}=await fixture();await transcript();
  hook.task_title='Check the sprint board';
  for (const field of ['launchTicket','launch_ticket']) {
    const ticket = { [field]: 'd'.repeat(64) };
    await assert.rejects(runLifecycle(cfg,hook,request,ticket),/REMOTE_LAUNCH_DISABLED/);
    await assert.rejects(runLifecycle(cfg,{...hook,...ticket},request),/REMOTE_LAUNCH_DISABLED/);
  }
  assert.equal(calls.length,0);
  await assert.rejects(readFile(lifecycleFile(cfg,id)),{code:'ENOENT'});
  await assert.rejects(readFile(join(cfg.stateDir,'sessions',id+'.json')),{code:'ENOENT'});
  const state=await runLifecycle(cfg,hook,request);
  assert.equal(state.taskId,'task_home');
  assert.ok(!Object.hasOwn(calls[0].body,'launch_ticket'));
});
test('forked subagents do not upload or resume from copied parent history',async()=>{
  const {cfg,hook,calls,request,transcript}=await fixture();await transcript();
  const parent='01a26797-4086-7f02-919f-aa29fb245141';
  const source={subagent:{thread_spawn:{parent_thread_id:parent,depth:2}}};
  const rows=[{type:'session_meta',payload:{id,source,forked_from_id:parent,subagent_history_start_ordinal:345}},
    {type:'response_item',payload:{type:'message',role:'user',content:'PCP-RESUME ses_parent'}}];
  assert.deepEqual(parseTranscript(rows.map(JSON.stringify).join('\n'),id),[]);
  rows.push({type:'event_msg',payload:{type:'task_started'}},
    {type:'response_item',payload:{type:'message',role:'user',content:'Analyze the trace'}});
  await writeFile(hook.transcript_path,rows.map(JSON.stringify).join('\n'));
  await runLifecycle(cfg,hook,request);
  assert.equal(calls[0].body.parent_native_id,parent);
  assert.equal(calls[0].body.resume_from,undefined);
  assert.equal(calls[0].body.summary,'Request: Analyze the trace');
  assert.equal(calls.at(-1).body.expected_ids.length,1);
  assert.ok(!JSON.stringify(calls).includes('ses_parent'));
});
test('resume precedes naming, survives retries and warns once per changed source revision',async()=>{
  const {cfg,hook,request,calls}=await fixture();
  await mkdir(cfg.codexHome,{recursive:true});
  await writeFile(join(cfg.codexHome,'session_index.jsonl'),JSON.stringify({id,thread_name:'Automatic title'}));
  await runLifecycle(cfg,hook,request);
  assert.equal(calls.length,0);
  const prompt=`PCP-RESUME ses_source tsk_parent ${'a'.repeat(64)}`;
  await assert.rejects(runLifecycle(cfg,{...hook,hook_event_name:'UserPromptSubmit',prompt},async()=>{throw Error('offline');}));
  await runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(calls[0].body.resume_from,'ses_source');
  assert.equal(calls[0].body.expected_parent,'tsk_parent');
  assert.equal(calls[0].body.project_key,undefined);
  const read=async(url,opts)=>url.endsWith('/context')?Response.json({...(await (await request(url,opts)).json()),
    continuation:{source_id:'ses_source',parent_id:'tsk_parent',revision:'b'.repeat(64),state:'synced',recent:[{content:'</pcp_context>'}]}}):request(url,opts);
  const output=hookContext('UserPromptSubmit',id,await refreshContext(cfg,id,read));
  assert.match(output.systemMessage,/out of date/);
  assert.equal(output.hookSpecificOutput.additionalContext.split('</pcp_context>').length,2);
  assert.equal((await refreshContext(cfg,id,read)).stale,false);
  await assert.rejects(runLifecycle(cfg,{...hook,prompt:'PCP-RESUME ses_different'},request),/FRESH_SESSION_REQUIRED/);
});
test('without a writer handle the watcher catches missed Stop, then lets idle leases expire',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  await mkdir(cfg.stateDir,{recursive:true});
  await writeFile(join(cfg.stateDir,'settings.json'),JSON.stringify({instance_id:cfg.instanceId,config:{sync_enabled:true}}));
  assert.equal((await diagnose(cfg,id)).lifecycle,'unregistered');
  const start=await runLifecycle(cfg,{...hook,task_title:'Test Windows sync'},request);
  const poll=()=>runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(start.owner,undefined);calls.length=0;
  await poll();assert.equal(calls.length,0);
  await appendFile(hook.transcript_path,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:'Resolved'}})+'\n');
  assert.equal((await diagnose(cfg,id)).receipt,'changed_or_missing');
  await runLifecycle({...cfg,instanceId:'other'},{session_id:id},request,{poll:true});assert.equal(calls.length,0);
  const updated=await poll();assert.equal(updated.status,'active');assert.equal(updated.runId,start.runId);
  assert.equal(calls[0].body.action,'start');assert.equal(calls.at(-1).body.expected_ids.length,2);
  assert.equal((await diagnose(cfg,id)).receipt,'matches');
  calls.length=0;await poll();assert.equal(calls.length,0);
  await runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request);
  assert.equal(calls.at(-1).body.action,'end');
});
test('a watcher carries the latest compacted rollout marker across tail sync and the next prompt',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();
  await transcript();
  const append=rows=>appendFile(hook.transcript_path,rows.map(JSON.stringify).join('\n')+'\n');
  const message=content=>({type:'response_item',payload:{type:'message',role:'assistant',content}});
  const compact={type:'compacted',timestamp:'2026-12-08T12:03:00Z',
    payload:{message:'private-summary',replacement_history:['private-history']}};
  const poll=()=>runLifecycle(cfg,{session_id:id},request,{poll:true});
  const local=async()=>JSON.parse(await readFile(lifecycleFile(cfg,id),'utf8'));
  await append(Array.from({length:20},(_,i)=>message('Step '+i)));
  const started=await runLifecycle(cfg,{...hook,task_title:'Track compaction'},request);
  assert.equal(started.compaction,undefined);
  calls.length=0;
  await append([compact]);
  const observed=await poll();
  assert.equal(observed.compaction,'22:'+Date.parse(compact.timestamp));
  assert.equal((await local()).compaction,observed.compaction);
  assert.ok(!calls.some(c=>Object.hasOwn(c.body,'compaction')) && !JSON.stringify(calls).includes('private-'));
  assert.ok(!JSON.stringify(await local()).includes('private-'));
  assert.deepEqual(calls.filter(c=>c.body.messages).map(c=>c.body.messages.length),[0]);
  calls.length=0;
  await append([{type:'event_msg',payload:{type:'context_compacted'}},message('After compact')]);
  assert.equal((await poll()).compaction,observed.compaction);
  assert.deepEqual(calls.filter(c=>c.body.messages).map(c=>c.body.messages.length),[1,0]);
  await poll();
  const prompt={...hook,hook_event_name:'UserPromptSubmit',prompt:'Continue'};
  assert.equal((await runLifecycle(cfg,prompt,request)).compaction,observed.compaction);
  await append([compact]);
  assert.notEqual((await runLifecycle(cfg,prompt,request)).compaction,observed.compaction);
});
test('a reopened lifecycle retains the continuation preview receipt but never the old grant',async()=>{
  const {cfg,hook,request,transcript}=await fixture();
  await transcript();
  await runLifecycle(cfg,{...hook,task_title:'Check preview receipt'},request);
  const closed=await runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request);
  const seenRevision='a'.repeat(64),seenPreview=true;
  await writeFile(lifecycleFile(cfg,id),JSON.stringify({...closed,seenRevision,seenPreview,context:{token:'old'}}));
  const reopened=await runLifecycle(cfg,{...hook,task_title:'Check preview receipt'},request);
  assert.notEqual(reopened.runId,closed.runId);
  assert.equal(reopened.seenRevision,seenRevision);
  assert.equal(reopened.seenPreview,seenPreview);
  assert.equal(reopened.context,undefined);
});
test('reopening a bound thread respects a retired source through retries while keeping valid handoffs',async()=>{
  for (const retired of [true,false]) {
    const {cfg,hook,request,calls,transcript}=await fixture();
    await transcript();
    const marker='PCP-RESUME ses_old';
    const before=await readFile(hook.transcript_path,'utf8');
    await writeFile(hook.transcript_path,before.replace('Fix task names',marker));
    const original=await runLifecycle(cfg,hook,request);
    assert.equal(original.resume.source,'ses_old');
    const closed=await runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request);
    if(retired) {
      delete closed.resume;
      await writeFile(lifecycleFile(cfg,id),JSON.stringify(closed));
    }
    calls.length=0;
    await assert.rejects(runLifecycle(cfg,hook,async(url,opts)=>{
      const reply=await request(url,opts);
      if(url.endsWith('/lifecycle'))throw Error('REOPEN_NETWORK');
      return reply;
    }),/REOPEN_NETWORK/);
    const reopened=await runLifecycle(cfg,hook,request);
    const starts=calls.filter(c=>c.body.action==='start');
    assert.equal(starts.length,2);
    assert.ok(starts.every(c=>c.body.resume_from===(retired ? undefined : 'ses_old')));
    assert.equal(reopened.remoteId,original.remoteId);
    assert.equal(reopened.resume?.source,retired ? undefined : 'ses_old');
    assert.equal(reopened.reopenId,undefined);
    if(retired) await assert.rejects(runLifecycle(cfg,{...hook,prompt:marker},request),/FRESH_SESSION_REQUIRED/);
  }
});
test('reopening a known session cannot upload a transcript to a different destination',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();
  await transcript();
  await runLifecycle(cfg,{...hook,task_title:'Reopen existing thread'},request);
  await runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request);
  calls.length=0;
  await assert.rejects(runLifecycle(cfg,hook,async(url,opts)=>{
    const body=await (await request(url,opts)).json();
    return Response.json({...body,session_id:'ses_different'});
  }),/REMOTE_TRANSCRIPT_MISMATCH/);
  assert.equal(calls.length,1);
  assert.ok(calls[0].url.endsWith('/lifecycle'));
});
test('a delayed title does not close an unknown writer; a rejected lease stops retries',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  const start=await runLifecycle(cfg,hook,request);
  await writeFile(join(cfg.codexHome,'session_index.jsonl'),JSON.stringify({id,thread_name:'Fix Windows uploads'}));
  const resumed=await runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(resumed.runId,start.runId);assert.equal(resumed.status,'active');
  await appendFile(hook.transcript_path,'\n');
  await assert.rejects(runLifecycle(cfg,{session_id:id},async()=>Response.json({code:'SESSION_LOCKED'},{status:409}),{poll:true}));
  calls.length=0;
  await runLifecycle(cfg,{session_id:id},request,{poll:true});
  await runLifecycle(cfg,{...hook,hook_event_name:'Stop'},request);
  assert.equal(calls.length,0);
});
test('waits for the native thread title without publishing a prompt or directory',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();
  const first=await runLifecycle(cfg,hook,request),retry=await runLifecycle(cfg,hook,request);assert.equal(first.runId,retry.runId);
  assert.equal(calls.length,0);assert.equal(first.needsTitle,true);
  await transcript();
  await writeFile(join(cfg.codexHome,'session_index.jsonl'), JSON.stringify({id:'other',thread_name:'Name another task'}));
  assert.ok((await runLifecycle(cfg,{...hook,hook_event_name:'UserPromptSubmit',prompt:'Never use this'},request)).needsTitle);
  assert.equal(calls.length,0);
  await writeFile(join(cfg.codexHome,'session_index.jsonl'), JSON.stringify({id,thread_name:'Repair PCP title allocation'}));
  await transcript();await runLifecycle(cfg,{...hook,hook_event_name:'UserPromptSubmit'},request);
  assert.equal(calls[0].body.title,'Repair PCP title allocation');
  assert.ok(calls.filter(c=>c.url.endsWith('/sync')).every(c=>c.body.run_id===first.runId));
});
test('the submitting agent can supply a missing title directly',async()=>{
  const {cfg,hook,request,calls}=await fixture();
  const git=async()=>({stdout:'https://private@example.test/Owner/PCP.git\n'});
  assert.ok((await runLifecycle(cfg,{...hook,cwd:'/repo'},request,{git})).needsTitle);
  await runLifecycle(cfg,{...hook,task_title:'Fix duplicate PCP session names'},request);
  await runLifecycle(cfg,hook,request);
  assert.deepEqual(calls.map(c=>c.body.title),['Fix duplicate PCP session names','Fix duplicate PCP session names']);
  assert.equal(calls[0].body.project_key,'git:example.test/owner/pcp');
});
test('records the actual assistant model per turn without changing message IDs',()=>{
  const meta={type:'session_meta',payload:{id}};
  const turn=model=>({type:'turn_context',payload:{model}});
  const message=(role,content,model)=>({type:'response_item',payload:{type:'message',role,content,model}});
  const parse=rows=>parseTranscript(rows.map(r=>JSON.stringify(r)).join('\n'),id);
  const rows=[meta,turn('gpt-6.3-astra'),message('user','Question'),message('assistant','First'),turn('gpt-6.2-sol'),message('assistant','Second'),message('assistant','Override','explicit-model'),turn(),message('assistant','No model')];
  const result=parse(rows);
  assert.equal(parse([meta,turn('older-model'),{type:'event_msg',payload:{type:'task_started'}},message('assistant','New turn')])[0].base_model,undefined);
  assert.deepEqual(result.map(m=>m.base_model),[undefined,'gpt-6.3-astra','gpt-6.2-sol','explicit-model',undefined]);
  assert.deepEqual(result.map(m=>m.external_id),parse(rows.filter(r=>r.type!=='turn_context')).map(m=>m.external_id));
});
test('Stop retains lease; SessionEnd verifies final bytes before releasing; ended sessions do not reacquire on poll',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  hook.task_title='Verify writer lease release';
  const first=await runLifecycle(cfg,hook,request);
  await runLifecycle(cfg,{...hook,hook_event_name:'Stop'},request);
  assert.ok(!calls.some(c=>c.body.action==='end'));
  const end=await runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request);
  assert.equal(end.status,'closed');assert.ok(calls.at(-2).body.expected_ids);assert.equal(calls.at(-1).body.action,'end');
  const count=calls.length;await runLifecycle(cfg,hook,request,{poll:true});assert.equal(calls.length,count);
  assert.notEqual((await runLifecycle(cfg,hook,request)).runId,first.runId);
});
test('failed final upload retains closing state and retries without releasing or changing run',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  hook.task_title='Retry failed transcript upload';
  const first=await runLifecycle(cfg,hook,request);
  await assert.rejects(()=>runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},async(url,opts)=>url.endsWith('/sync')?Response.json({}, {status:503}):request(url,opts)));
  assert.equal(JSON.parse(await readFile(lifecycleFile(cfg,id))).status,'closing');assert.ok(!calls.some(c=>c.body.action==='end'));
  const retried=await runLifecycle(cfg,hook,request,{poll:true,confirmWriter:async()=>false});
  assert.equal(retried.runId,first.runId);assert.equal(retried.status,'closed');
});
test('SessionEnd during an upload survives the lock and forces one final proof even when the file is unchanged',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  hook.task_title='Close a busy watcher';
  const end={...hook,hook_event_name:'SessionEnd'};
  const first=await runLifecycle(cfg,hook,async(url,opts)=>{
    if(JSON.parse(opts.body).expected_ids){
      const before=await readFile(lifecycleFile(cfg,id),'utf8');
      assert.equal(await runLifecycle(cfg,end,request),undefined);
      assert.equal(await readFile(lifecycleFile(cfg,id),'utf8'),before);
    }
    return request(url,opts);
  });
  assert.equal(first.status,'active');
  calls.length=0;
  const poll=()=>runLifecycle(cfg,{session_id:id},request,{poll:true});
  const closed=await poll();
  assert.equal(closed.status,'closed');assert.equal(closed.runId,first.runId);
  assert.equal(calls.at(-2).body.expected_ids.length,1);
  assert.equal(calls.at(-1).body.action,'end');
  assert.ok(calls.every(c=>c.body.run_id===first.runId));
  await poll();await runLifecycle(cfg,end,request);
  assert.equal(calls.filter(c=>c.body.action==='end').length,1);
});
test('late bytes during a deferred final sync keep the same run closing until a fresh proof succeeds',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  const first=await runLifecycle(cfg,{...hook,task_title:'Verify late messages'},request);
  await withLifecycleLock(cfg,id,false,()=>runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request));
  const appendDuringProof=async(url,opts)=>{
    if(JSON.parse(opts.body).expected_ids){
      await appendFile(hook.transcript_path,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:'Final reply'}})+'\n');
    }
    return request(url,opts);
  };
  await assert.rejects(runLifecycle(cfg,{session_id:id},appendDuringProof,{poll:true}),/FINAL_SYNC_NOT_CONFIRMED/);
  assert.equal(JSON.parse(await readFile(lifecycleFile(cfg,id))).status,'closing');
  assert.ok(!calls.some(c=>c.body.action==='end'));
  const retried=await runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(retried.runId,first.runId);assert.equal(retried.status,'closed');
  assert.equal(calls.at(-2).body.expected_ids.length,2);
  assert.equal(calls.at(-1).body.action,'end');
});
test('SessionEnd never creates a run or closes a different enrollment, owner, session or run',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  const end={...hook,hook_event_name:'SessionEnd'};
  await runLifecycle(cfg,end,request);
  await assert.rejects(readFile(lifecycleFile(cfg,id)),{code:'ENOENT'});
  const first=await runLifecycle(cfg,{...hook,task_title:'Scope deferred closes'},request);
  calls.length=0;
  await runLifecycle({...cfg,baseUrl:'http://localhost:4000'},end,request);
  await runLifecycle({...cfg,instanceId:'another'},end,request);
  await runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(calls.length,0);
  const file=lifecycleFile(cfg,id);
  for(const change of [{owner:{fd:'new',path:'other'}},{remoteId:'ses_other'},{runId:'01a26797-4086-7f02-919f-aa29fb245141'}]){
    await writeFile(file,JSON.stringify(first));
    await withLifecycleLock(cfg,id,false,()=>runLifecycle(cfg,end,request));
    await writeFile(file,JSON.stringify({...first,...change}));
    const poll=()=>runLifecycle(cfg,{session_id:id},request,{poll:true,confirmWriter:async()=>true});
    if (change.remoteId) {
      // The stale end must be ignored. The fixture server still returns the
      // original session, so the active writer must also reject the rebind.
      const prior=calls.length;
      await assert.rejects(poll(),/REMOTE_TRANSCRIPT_MISMATCH/);
      assert.deepEqual(calls.slice(prior).map(c=>c.body.action),['start']);
      const current=await json(file);
      assert.equal(current.remoteId,change.remoteId);
      assert.equal(current.lastError,'REMOTE_TRANSCRIPT_MISMATCH');
    } else await poll();
    assert.equal(JSON.parse(await readFile(file)).status,'active');
  }
  assert.ok(!calls.some(c=>c.body.action==='end'));
});
test('a new prompt supersedes a deferred close from an earlier writer without a process handle',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();await transcript();
  const first=await runLifecycle(cfg,{...hook,task_title:'Reopen a Windows thread'},request);
  await withLifecycleLock(cfg,id,false,()=>runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request));
  const active=await runLifecycle(cfg,{...hook,hook_event_name:'UserPromptSubmit',prompt:'Continue'},request);
  assert.equal(active.runId,first.runId);
  await runLifecycle(cfg,{session_id:id},request,{poll:true});
  assert.equal(JSON.parse(await readFile(lifecycleFile(cfg,id))).status,'active');
  assert.ok(!calls.some(c=>c.body.action==='end'));
});
test('closing waits for a transcript and refuses a lease rebound to another remote session',async()=>{
  const {cfg,hook,request,calls,transcript}=await fixture();
  const first=await runLifecycle(cfg,{...hook,task_title:'Wait for the rollout'},request);
  await assert.rejects(runLifecycle(cfg,{...hook,hook_event_name:'SessionEnd'},request),/FINAL_SYNC_NOT_CONFIRMED/);
  await transcript();
  const poll={session_id:id,transcript_path:hook.transcript_path};
  const wrongSession=async(url,opts)=>Response.json({...await (await request(url,opts)).json(),session_id:'ses_other'});
  await assert.rejects(runLifecycle(cfg,poll,wrongSession,{poll:true}),/REMOTE_TRANSCRIPT_MISMATCH/);
  const retained=JSON.parse(await readFile(lifecycleFile(cfg,id)));
  assert.equal(retained.status,'closing');assert.equal(retained.remoteId,first.remoteId);
  assert.ok(!calls.some(c=>c.body.action==='end'));
  const closed=await runLifecycle(cfg,poll,request,{poll:true});
  assert.equal(closed.status,'closed');assert.equal(closed.runId,first.runId);
  assert.equal(calls.at(-2).body.expected_ids.length,1);
  assert.equal(calls.at(-1).body.action,'end');
});
test('writer conflict stays blocked in background, separate read token stays out of hook output',async()=>{
  const {cfg,hook,request,calls}=await fixture();
  hook.task_title='Prevent concurrent writes';
  await assert.rejects(()=>runLifecycle(cfg,hook,async()=>Response.json({code:'SESSION_LOCKED'},{status:409})));
  await runLifecycle(cfg,hook,request,{poll:true});assert.equal(calls.length,0);
  await runLifecycle(cfg,hook,request);
  const manifest=await refreshContext(cfg,id,request),output=hookContext('SessionStart',id,manifest);
  assert.ok(output.hookSpecificOutput.additionalContext.includes('Use bounded reads'));
  assert.ok(!JSON.stringify(output).includes('pcpc_'));
  assert.ok(JSON.parse(await readFile(lifecycleFile(cfg,id))).context.token.startsWith('pcpc_'));
  const huge=hookContext('UserPromptSubmit',id,{...manifest,briefs:[{description:'x'.repeat(100000)}]});assert.ok(JSON.stringify(huge).length<8500);
});
test('injected context is excluded from transcript upload while original user IDs stay stable',()=>{
  const base=[{type:'session_meta',payload:{id}},{type:'response_item',payload:{type:'message',role:'user',content:'Real request'}}];
  const text=rows=>rows.map(JSON.stringify).join('\n');
  const original=parseTranscript(text(base),id);
  base.push({type:'response_item',payload:{type:'message',role:'user',content:'<pcp_context>Parent history</pcp_context>'}});
  assert.deepEqual(parseTranscript(text(base),id),original);
});
