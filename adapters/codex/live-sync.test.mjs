import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json } from './lib/instance.mjs';
import { runLifecycle, lifecycleFile } from './lib/lifecycle.mjs';
import { refreshLiveSync } from './lib/live-sync.mjs';
import { track } from './lib/transcript.mjs';
import { refreshAllActivity } from './lib/bound-presence.mjs';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'contextshare-live-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cfg={stateDir:join(root,'state'),codexHome:root,instanceId:'instance',deviceId:'device',baseUrl:'https://example.test'};
  const settings={instance_id:cfg.instanceId,device_id:cfg.deviceId,purpose:'upload',config:{sync_enabled:true}};
  const saveSettings=()=>atomic(join(cfg.stateDir,'settings.json'),JSON.stringify(settings));
  await saveSettings();
  const id=randomUUID(), session='ses_home', path=join(root,'sessions','rollout-'+id+'.jsonl');
  const append=(payload,type='response_item')=>appendFile(path,JSON.stringify({type,timestamp:new Date(),payload})+'\n');
  await atomic(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n');
  await append({type:'message',role:'user',content:'Record my task'});
  const hook={session_id:id,transcript_path:path,hook_event_name:'SessionStart',task_title:'Record current task'};
  const file=await track(cfg,hook);
  hook.transcript_path=file;
  const calls=[];
  const request=async(url,options)=>{
    const body=JSON.parse(options.body);
    calls.push(body);
    assert.equal(body.native_id,id);
    return Response.json({session_id:session,task_id:'tsk_home',external_key:'device:codex:'+id,
      lease:{run_id:body.run_id,expires_at:new Date(Date.now()+65000).toISOString()},lease_accepted:true,
      verified:!!body.expected_ids,sync:{state:'synced',source_fingerprint:body.fingerprint}});
  };
  const state=await runLifecycle(cfg,hook,request);
  const save=()=>atomic(lifecycleFile(cfg,id),JSON.stringify(state));
  const receipt=()=>json(join(cfg.stateDir,'receipts',id+'.json'));
  calls.length=0;
  return {cfg,request,append,calls,path,state,settings,save,saveSettings,receipt,id};
}

test('an expired Windows writer with fresh changed bytes uploads the same run before recovering activity',async t=>{
  const f=await fixture(t);
  f.state.expiresAt=new Date(0).toISOString();
  await f.save();
  await f.append({type:'task_started',turn_id:'current'},'event_msg');
  await f.append({type:'message',role:'assistant',content:'New result'});
  const old=new Date(Date.now()-86400000);
  await utimes(f.path,old,old);
  await atomic(join(f.cfg.stateDir,'sessions',randomUUID()+'.json'),'{');
  await refreshLiveSync(f.cfg,f.request);
  assert.equal(f.calls[0].action,'start');
  assert.ok(f.calls.every(row=>row.run_id===f.state.runId));
  assert.equal((await f.receipt()).turns,2);
  const count=f.calls.length;
  await refreshLiveSync(f.cfg,f.request);
  assert.equal(f.calls.length,count);
  await refreshAllActivity(f.cfg,f.request,{platform:'win32'});
  assert.equal(f.calls.at(-1).lease.activity,'working');
  assert.equal(f.calls.at(-1).lease.state,'synced');
});

test('an append during remote proof retries the verified prefix once without starting a replacement writer',async t=>{
  const f=await fixture(t);
  await f.append({type:'message',role:'assistant',content:'First batch'});
  let growing=true;
  await refreshLiveSync(f.cfg,async(url,options)=>{
    const reply=await f.request(url,options);
    if (growing && f.calls.at(-1).expected_ids) {
      growing=false;
      await f.append({type:'message',role:'assistant',content:'Second batch'});
    }
    return reply;
  });
  assert.equal((await f.receipt()).turns,3);
  assert.equal(f.calls.filter(r=>r.action==='start').length,1);
  assert.equal(f.calls.filter(r=>r.expected_ids).length,2);
  assert.equal((await json(lifecycleFile(f.cfg,f.id))).runId,f.state.runId);
});

test('a live pass cannot cross a changed registration, session, connection or sync setting',async t=>{
  const f=await fixture(t);
  await f.append({type:'message',role:'assistant',content:'Local only'});
  for (const change of [{instanceId:'other'},{status:'blocked'},{status:'closed'},{remoteId:'ses_other'},
      {externalKey:'elsewhere'},{runId:randomUUID()},{transcript_path:'different'}]) {
    await atomic(lifecycleFile(f.cfg,f.id),JSON.stringify({...f.state,...change}));
    await refreshLiveSync(f.cfg,f.request);
  }
  await f.save();
  f.settings.config.sync_enabled=false;
  await f.saveSettings();
  await refreshLiveSync(f.cfg,f.request);
  assert.deepEqual(f.calls,[]);
  f.settings.config.sync_enabled=true;
  await f.saveSettings();
  await refreshLiveSync(f.cfg,async(url,options)=>{
    f.settings.config.sync_enabled=false;
    await f.saveSettings();
    return f.request(url,options);
  });
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].action,'start');
  assert.equal((await f.receipt()).turns,1);
});
