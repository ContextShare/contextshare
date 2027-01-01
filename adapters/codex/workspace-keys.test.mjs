import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { assertFields, loopback, runCli, temporaryDirectory, testWith } from './adapter-fixture.mjs';
import { atomic,json } from './lib/instance.mjs';
import { applyConfig } from './lib/config.mjs';
import { localDrive,taskGroupingGuidance,workspaceEvidence,workspaceKeys } from './lib/launch.mjs';
import { promptContext } from './hooks/instance-hook.mjs';
import { lifecycleFile,runLifecycle } from './lib/lifecycle.mjs';

const key=path=>createHash('sha256').update(JSON.stringify(['pin_workspace',path])).digest('hex');
const root=key('/srv/repo');
const git=async()=>({stdout:'https://private@example.test/Owner/Repo.git\n'});

async function fixture(t,keys=[root]) {
  const dir = await temporaryDirectory(t, 'contextshare-keys-');
  const cfg={stateDir:join(dir,'state'),codexHome:join(dir,'codex'),baseUrl:'https://example.test',
    instanceId:'pin_workspace',deviceId:'win-desktop',token:'pcpi_'+'a'.repeat(64)};
  const file=join(cfg.stateDir,'settings.json');
  const account={instance_id:cfg.instanceId,device_id:cfg.deviceId,config:{sync_enabled:true,poll_seconds:30},
    client_type:'plugin',purpose:'upload',session_id:null};
  const settings={...account,workspace_roots:{version:1,keys}};
  const labelSettings=(labels,ttl)=>({...account,revision:1,config:{schema_version:1,...account.config},
    credential_expires_at:new Date(Date.now()+ttl).toISOString(),task_grouping:{version:1,labels}});
  const advertise=patch=>atomic(file,JSON.stringify({...settings,...patch}));
  await advertise();
  const id=randomUUID(), hook={session_id:id,hook_event_name:'SessionStart',cwd:'/srv/repo/private-child',task_title:'Investigate session startup'};
  const prompt={session_id:id,hook_event_name:'UserPromptSubmit',prompt:'Private question'};
  const promptText=async policy=>(await promptContext(cfg,policy,prompt,async(url,options)=>{
    assert.ok(url.endsWith('/capabilities'));
    assert.equal(options.body,undefined);
    return Response.json({});
  })).hookSpecificOutput.additionalContext;
  const writeReceipt=()=>atomic(join(cfg.stateDir,'receipts',id+'.json'),
    JSON.stringify({instance_id:cfg.instanceId,baseUrl:cfg.baseUrl}));
  async function saveConfig() {
    const file=join(cfg.stateDir,'instance.json');
    await atomic(file,JSON.stringify(cfg));
    cfg.configFile=file;
    return file;
  }
  const calls=[];
  async function request(url,opts) {
    assert.ok(url.endsWith('/lifecycle'));
    calls.push(JSON.parse(opts.body));
    return Response.json({session_id:'ses_workspace',task_id:'tsk_workspace',external_key:cfg.deviceId+':codex:'+id,
      lease:{expires_at:new Date(Date.now()+65_000).toISOString()}});
  }
  const run=(patch={},send=request,options={})=>runLifecycle(cfg,{...hook,...patch},send,{git,...options});
  return {cfg,id,file,advertise,calls,run,request,prompt,promptText,labelSettings,writeReceipt,saveConfig};
}

async function titled(t,baseUrl) {
  const f=await fixture(t), {cfg,id,prompt}=f;
  if (baseUrl) cfg.baseUrl=baseUrl;
  const settings={...f.labelSettings(['general life','general mathematics'],300_000),workspace_roots:{version:1,keys:[root]}};
  const rename=title=>atomic(join(cfg.codexHome,'session_index.jsonl'),JSON.stringify({id,thread_name:title}));
  const title='Prove a theorem';
  await rename(title);
  await applyConfig(cfg,settings);
  const file=lifecycleFile(cfg,id);
  const submit=(labelChoice,request=f.request)=>runLifecycle(cfg,{...prompt,prompt:undefined},request,{labelChoice});
  return {...f,settings,title,rename,file,submit};
}

test('an existing native title gets a numbered label before registration without exposing the title or prompt',async t=>{
  const url = await loopback(t, async (route, body) => {
    const response = route.endsWith('/lifecycle') ? await f.request(route, { body }) : Response.json({ enabled: false });
    return response.text();
  });
  const f = await titled(t, url);
  const {cfg,id,settings,prompt,file,calls}=f;
  const configFile=await f.saveConfig();
  const text=await f.promptText(settings);
  assert.match(text,/pcp-title\.mjs.+--label 0/);
  assert.ok(text.includes('[[1,"general life"],[2,"general mathematics"]]'));
  assert.doesNotMatch(text,/Prove a theorem|Private question|pcpi_|Short action and target/);
  const waiting=await json(file);
  assert.doesNotMatch(JSON.stringify(waiting),/Prove a theorem|Private question|general life|general mathematics|pcpi_/);
  assert.equal((await runLifecycle(cfg,{session_id:id},f.request,{poll:true})).labelOffer.at,waiting.labelOffer.at);
  assert.equal(calls.length,0);
  const { stdout, stderr } = await runCli('pcp-title', [id, '--label', '2'], {
    env:{...process.env,PCP_INSTANCE_CONFIG:configFile,CODEX_THREAD_ID:id},timeout:15_000,
  });
  assert.match(stdout,/Registered PCP task tsk_workspace/);
  assert.doesNotMatch(stdout+stderr,/Prove a theorem|Private question|general mathematics|pcpi_/);
  assert.deepEqual(calls,[{native_id:id,run_id:waiting.runId,action:'start',title:'[general mathematics] '+f.title}]);
  const bound=await json(file);
  assertFields(bound, { labelOffer: undefined, taskTitle: undefined });
  await runLifecycle(cfg,prompt,f.request);
  assert.equal(calls[1].title,f.title);
  await f.rename('Changed native title');
  await runLifecycle(cfg,prompt,f.request);
  assert.equal(calls[2].title,'Changed native title');
});

test('an untitled first prompt gets its remote Rules after a scope change during registration',async t=>{
  const f=await fixture(t);
  const {cfg,id}=f;
  const binding={home_session_id:'ses_workspace',task_id:'tsk_workspace'};
  const requests=[];
  cfg.baseUrl=await loopback(t,async (route,body,res)=>{
    requests.push(route.split('/').at(-1));
    if (route.endsWith('/lifecycle')) return (await f.request(route,{body})).text();
    if (route.endsWith('/context-grants')) return JSON.stringify({
      enabled:true,binding,access_token:'pcpc_'+'c'.repeat(64),expires_at:new Date(Date.now()+600_000).toISOString(),
    });
    if (requests.length===3) {
      res.statusCode=403;
      return JSON.stringify({code:'CONTEXT_SCOPE_CHANGED',error:'private details'});
    }
    return JSON.stringify({...binding,level:'L1',revision:'1'.repeat(64),rules_revision:'2'.repeat(64),
      unchanged:false,rules_unchanged:false,rules:{status:'ready',text:'Verify the project layout.'},
      briefs:[],sources:[],siblings:[]});
  });
  const configFile=await f.saveConfig();
  const pending=await runLifecycle(cfg,f.prompt,f.request);
  assert.equal(pending.needsTitle,true);
  const {stdout,stderr}=await runCli('pcp-title',[id,'Review the project'],{
    env:{...process.env,PCP_INSTANCE_CONFIG:configFile,CODEX_THREAD_ID:id},timeout:15_000,
  });
  assert.deepEqual(requests,['lifecycle','context-grants','context','context-grants','context']);
  assert.match(stdout,/Verify the project layout/);
  assert.doesNotMatch(stdout+stderr,/private details|pcpc_|pcpi_/);
});

test('native label selection expires, respects updated settings and never stalls a stop or unlabelled choice',async t=>{
  for (const reason of ['declined','expired','stop','reordered','removed','renamed','credential','receipt']) {
    const f=await titled(t);
    const {cfg,id,file,settings,prompt}=f;
    const first=await runLifecycle(cfg,prompt,f.request);
    assert.deepEqual(first.labelOptions,settings.task_grouping.labels);
    const choice={scope:first.labelOffer.scope,runId:first.runId,index:reason==='declined'?0:2};
    await assert.rejects(f.submit({...choice,index:3}),/INVALID_LABEL_CHOICE/);
    await assert.rejects(f.submit({...choice,runId:randomUUID()}),/INVALID_LABEL_CHOICE/);
    assert.equal(f.calls.length,0);
    if (reason==='reordered') await applyConfig(cfg,{...settings,task_grouping:{version:1,labels:['general mathematics','general life']}});
    if (reason==='removed') await applyConfig(cfg,{...settings,task_grouping:undefined});
    if (reason==='renamed') await f.rename('New user title');
    if (reason==='credential') cfg.token='pcpi_'+'b'.repeat(64);
    if (reason==='receipt') await f.writeReceipt();
    if (reason==='expired') {
      const pending=await json(file);
      pending.labelOffer.at-=91_000;
      await atomic(file,JSON.stringify(pending));
      await runLifecycle(cfg,{session_id:id},f.request,{poll:true});
    } else if (reason==='stop') await runLifecycle(cfg,{session_id:id,hook_event_name:'Stop'},f.request);
    else await f.submit(choice);
    assert.equal(f.calls[0].title,reason==='renamed'?'New user title':f.title,reason);
    await assert.rejects(f.submit(choice),/INVALID_LABEL_CHOICE/);
    assert.equal(f.calls.length,1);
  }
});

test('a poll can find the title first and retry a chosen label without asking again or duplicating the prefix',async t=>{
  const f=await titled(t);
  const {cfg,id,prompt,file}=f;
  const transcript_path=join(cfg.codexHome,'sessions','rollout-'+id+'.jsonl');
  const start=await runLifecycle(cfg,{session_id:id,hook_event_name:'SessionStart'},f.request);
  assert.ok(start.needsTitle);
  await atomic(transcript_path,[
    {type:'session_meta',payload:{id}},
    {type:'response_item',payload:{type:'message',role:'user',content:prompt.prompt}},
  ].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const first=await runLifecycle(cfg,{session_id:id,transcript_path},f.request,{poll:true});
  assert.deepEqual(first.labelOptions,f.settings.task_grouping.labels);
  const next=await runLifecycle(cfg,prompt,f.request);
  assert.deepEqual(next.labelOffer,first.labelOffer);
  assert.equal(f.calls.length,0);
  const choice={runId:start.runId,scope:next.labelOffer.scope,index:2};
  let failed;
  await assert.rejects(f.submit(choice,async(url,options)=>{
    failed=JSON.parse(options.body);
    return Response.json({code:'TEMPORARY'},{status:503});
  }),/HTTP_503/);
  assert.equal((await json(file)).labelOffer.choice,2);
  const retry=await runLifecycle(cfg,{session_id:id},async(url,options)=>{
    if (!url.endsWith('/sync')) return f.request(url,options);
    const body=JSON.parse(options.body);
    return Response.json({session_id:'ses_workspace',external_key:cfg.deviceId+':codex:'+id,
      verified:!!body.expected_ids,sync:{state:'synced',source_fingerprint:body.fingerprint}});
  },{poll:true});
  assert.equal(retry.status,'active');
  assert.equal(failed.title,'[general mathematics] '+f.title);
  assert.deepEqual(f.calls.filter(call=>call.action==='start'),[failed]);
});

test('explicit labels, project evidence, preserved bindings and long titles bypass the numbered choice',async t=>{
  for (const [title,hints,options] of [
    ['[general mathematics] Check a proof'],['[unknown] Check a proof'],['Unknown: Check a proof'],
    ['Review '+'x'.repeat(93)],['Native title',{task_title:'Explicit task title'}],
    ['Repository title',{cwd:'/project'},{git}],['Workspace title',{cwd:'/srv/repo'},{git:async()=>({stdout:''})}],
    ['Child title',{parent_thread_id:randomUUID()}],['Parent supplied',{agent_id:'worker'}],
    ['Resumed title',{source:'resume'}],['Compacted title',{source:'compact'}],['Known receipt'],['Blocked writer'],
  ]) {
    const f=await titled(t);
    await f.rename(title);
    if (title==='Known receipt') await f.writeReceipt();
    if (title==='Blocked writer') await atomic(f.file,JSON.stringify({instanceId:f.cfg.instanceId,
      baseUrl:f.cfg.baseUrl,runId:randomUUID(),status:'blocked'}));
    const state=await runLifecycle(f.cfg,{...f.prompt,...hints},f.request,options);
    assert.equal(state.status,'active',title);
    assert.equal(f.calls[0].title,hints?.task_title ?? title);
  }
});

test('only a fresh, private, unassigned naming prompt sees eligible account labels',async t=>{
  const {cfg,file,labelSettings,promptText}=await fixture(t);
  const settings=labelSettings(['Course notes','数学'],100_000);
  const apply=(patch={})=>applyConfig(cfg,{...settings,...patch});
  const guidance=(state={},patch={})=>taskGroupingGuidance({...cfg,...patch},state);
  assert.equal(await guidance(),'');
  await apply();
  const valid=await guidance();
  assert.match(valid,/\[Label\].+only if one account label clearly matches/);
  assert.match(valid,/\["Course notes","数学"\]/);
  assert.doesNotMatch(valid,/pcpi_|pcp_context|pin_workspace/);
  assert.equal(await guidance({workspaceEvidence:{keys:[key('<local-disk>')]}}),valid);
  assert.equal(await guidance({},{instanceId:undefined,deviceId:undefined}),valid);
  const output=await promptText(settings);
  assert.ok(output.includes(valid));
  assert.match(output,/pcp-title\.mjs/);
  assert.doesNotMatch(output,/Private question|pcpi_/);
  for (const state of [{projectKey:'project'},{parentNativeId:'parent'},{resume:{}},{remoteId:'old'},
    {reopenId:'old'},{reconnecting:true},{recovered:true},{registered:true},
    {workspaceEvidence:{keys:[root]}},{workspaceEvidence:{keys:'bad'}}])
    assert.equal(await guidance(state),'');
  for (const patch of [{token:'pcpi_'+'b'.repeat(64)},{baseUrl:'https://other.invalid'},
    {instanceId:'other'},{deviceId:'other'}]) assert.equal(await guidance({},patch),'');
  const stale=new Date(Date.now()-180_000);
  await utimes(file,stale,stale);
  assert.equal(await guidance(),'');
  for (const patch of [{purpose:'resume'},{client_type:'manual'},{session_id:'ses_scoped'},
    {credential_expires_at:null},{credential_expires_at:stale.toISOString()},
    {config:{...settings.config,sync_enabled:false}},{task_grouping:{version:2,labels:['Study']}}]) {
    await apply(patch);
    assert.equal(await guidance(),'');
  }
  for (const labels of [[],['</pcp_context>'],['Group\nsecond'],['a;run'],['Not  normalized'],
    ['pcpi_'+'a'.repeat(28)],['x'.repeat(65)],['one',false],Array(129).fill('a'),Array(80).fill('b'.repeat(64))]) {
    await apply({task_grouping:{version:1,labels}});
    assert.equal(await guidance(),'');
  }
  await apply();
  const cached=await json(file);
  assert.ok(!JSON.stringify(cached).includes(cfg.token));
  cached.task_grouping.labels=['A different account'];
  await atomic(file,JSON.stringify(cached));
  assert.equal(await guidance(),'');
  await atomic(file,'broken');
  assert.equal(await guidance(),'');
});

test('workspace hints intersect advertised complete ancestors, longest first, without revealing a child directory',async t=>{
  const parent=key('/srv'),unrelated=key('/srv/repository'),partial=key('/srv/repo/private');
  const f=await fixture(t,[parent,unrelated,root,partial,root]);
  await f.run();
  const [start]=f.calls;
  assert.deepEqual(start.workspace_keys,[root,parent]);
  assert.equal(start.project_key,'git:example.test/owner/repo');
  assert.ok(!JSON.stringify(start).includes(key('/srv/repo/private-child')));
  assert.doesNotMatch(JSON.stringify(start),/private|\/srv\/|directory|cwd/);
  assert.equal((await json(lifecycleFile(f.cfg,f.id))).workspaceEvidence,undefined);
  await f.run({hook_event_name:'UserPromptSubmit',prompt:'Continue'});
  assert.ok(!('workspace_keys' in f.calls[1]));
});

test('Windows extended and UNC paths use lowercase hashes while POSIX paths stay case-sensitive',async t=>{
  const win=key('d:/documents/repo'),unc=key('//host/share/repo'),share=key('//host/share');
  const f=await fixture(t,[win,unc,share,root,key('//host'),key('d:'),key('/')]);
  for (const [cwd,expected] of [
    ['D:\\DOCUMENTS\\Repo\\src\\',[win]],['\\\\?\\D:\\Documents\\Repo\\',[win]],
    ['d:/Documents//Repo/inside',[win]],['\\\\?\\UNC\\HOST\\SHARE\\Repo\\src',[unc,share]],
    ['//Host/share/REPO',[unc,share]],['/srv//repo/',[root]],['/srv/Repo',[]],['/srv/repo2',[]],
  ]) assert.deepEqual(await workspaceKeys(f.cfg,await workspaceEvidence(f.cfg,cwd)),expected,cwd);
  await f.advertise({workspace_roots:{version:1,keys:[]}});
  await f.run();
  assert.deepEqual(f.calls[0].workspace_keys,[]);
});

const workspaceTest = testWith(fixture);

workspaceTest('absolute paths are required and transient, malformed or escaping paths provide no evidence', async f => {
  for (const cwd of [undefined,'','repo','D:repo','C:/','/','//server','C:/work/../wrong',
    '/srv/./repo','/srv/repo/../escape','/srv/repo\nnext','/srv/.codex/worktrees/123/repo',
    'C:\\User\\.CODEX\\scratch\\repo','/srv/.codex/tmp/a','/srv/.local/share/opencode/session-manager/projects/repo',
    '\\\\?\\GLOBALROOT\\Device\\Volume','C:/bad:name','\\relative','/srv/'+'a'.repeat(1024),
    'D:/Documents/Codex/2026-12-20/scratch-job']) {
    assert.equal(await workspaceEvidence(f.cfg,cwd),undefined,cwd);
  }
  await f.run({cwd:undefined});
  assert.ok(!('workspace_keys' in f.calls[0]));
});

workspaceTest('unsupported, stale and foreign check-ins omit even negative evidence', async f => {
  for (const patch of [{device_id:'other'}, {instance_id:'pin_other'},{purpose:'resume'}, {session_id:'ses_only'},
    {config:{sync_enabled:false}},{credential_expires_at:'2020-01-01T00:00:00Z'},{workspace_roots:undefined},
    {workspace_roots:{version:2,keys:[root]}},{workspace_roots:{version:1,keys:[root,'malformed']}}]) {
    await f.advertise(patch);
    assert.equal(await workspaceEvidence(f.cfg,'/srv/repo'),undefined);
  }
  await f.advertise();
  const past=new Date(Date.now()-180000);
  await utimes(f.file,past,past);
  await f.run();
  assert.ok(!('workspace_keys' in f.calls[0]));
  await atomic(f.file,'broken');
  assert.equal(await workspaceEvidence(f.cfg,'/srv/repo'),undefined);
});

test('a delayed title can reuse matching advertised keys without retaining cwd',async t=>{
  for (const mode of ['same','withdrawn','new-device','expired','foreign-key']) {
    const f=await fixture(t);
    const pending=await f.run({task_title:undefined});
    assert.equal(pending.needsTitle,true);
    assert.equal(f.calls.length,0);
    const file=lifecycleFile(f.cfg,f.id);
    const saved=await json(file);
    assert.doesNotMatch(JSON.stringify(saved),/private-child|\/srv\//);
    if (mode==='withdrawn') await f.advertise({workspace_roots:{version:1,keys:[]}});
    if (mode==='new-device') await f.advertise({device_id:'other'});
    if (mode==='expired') saved.workspaceEvidence.at-=180000;
    if (mode==='foreign-key') saved.workspaceEvidence.keys.push(key('/other'));
    await atomic(file,JSON.stringify(saved));
    await f.run({hook_event_name:'UserPromptSubmit',cwd:undefined});
    assertFields(f.calls[0], { run_id: pending.runId, project_key: 'git:example.test/owner/repo' }, mode);
    assert.deepEqual(f.calls[0].workspace_keys,mode==='same'?[root]:undefined,mode);
  }
});

test('a continuation, previously bound session or reopened writer never reports workspace keys',async t=>{
  for (const mode of ['marker','receipt','closed','native']) {
    const f=await fixture(t);
    if (mode==='closed') {
      const state=await f.run();
      await atomic(lifecycleFile(f.cfg,f.id),JSON.stringify({...state,status:'closed'}));
    }
    if (mode==='receipt') await f.writeReceipt();
    await f.run(mode==='marker'?{prompt:'PCP-RESUME ses_source'}:mode==='native'?{source:'resume'}:{});
    assert.ok(!('workspace_keys' in f.calls.at(-1)),mode);
  }
});

workspaceTest('a replaced enrollment or credential cannot reuse the pending workspace evidence', async f => {
  const configFile=await f.saveConfig();
  const draft=await f.run({task_title:undefined});
  assert.deepEqual(draft.workspaceEvidence.keys,[root]);
  await atomic(configFile,JSON.stringify({...f.cfg,token:'pcpi_'+'b'.repeat(64)}));
  await f.run({cwd:undefined,hook_event_name:'UserPromptSubmit'});
  assert.ok(!('workspace_keys' in f.calls[0]));
});

workspaceTest('a watcher title retry rechecks the advertised roots and never guesses a checkout from its own cwd', async f => {
  let attempt=0;
  const reply=async(url,opts)=>{
    if (++attempt===1) {
      assert.deepEqual(JSON.parse(opts.body).workspace_keys,[root]);
      return Response.json({code:'TASK_TITLE_REQUIRED'},{status:409});
    }
    return f.request(url,opts);
  };
  const first=await f.run({},reply);
  assert.equal(first.needsTitle,true);
  await runLifecycle(f.cfg,{session_id:f.id},reply,{poll:true});
  assert.deepEqual(f.calls[0].workspace_keys,[root]);
  assert.equal(f.calls[0].run_id,first.runId);
});

test('client limits evidence to the 64 most specific advertised ancestors',async t=>{
  const paths=Array.from({length:70},(_,i)=>'/r'+'/d'.repeat(i));
  const f=await fixture(t,paths.map(key));
  await f.run({cwd:paths.at(-1)});
  assert.deepEqual(f.calls[0].workspace_keys,paths.reverse().slice(0,64).map(key));
});

test('only an explicit legacy schema rejection retries the same writer without workspace keys',async t=>{
  for (const [status,code,canRetry] of [[400,'INVALID_LIFECYCLE_REQUEST',true],[400,'OTHER',false],
    [409,'SESSION_LOCKED',false],[500,'INVALID_LIFECYCLE_REQUEST',false]]) {
    const f=await fixture(t);
    const requests=[];
    const attempt=f.run({},async(url,opts)=>{
      requests.push(JSON.parse(opts.body));
      if (requests.length===1) return Response.json({code},{status});
      return f.request(url,opts);
    });
    if (!canRetry) { await assert.rejects(attempt); assert.equal(requests.length,1); continue; }
    await attempt;
    assert.equal(requests.length,2);
    const {workspace_keys,...legacy}=requests[0];
    assert.deepEqual(workspace_keys,[root]);
    assert.deepEqual(requests[1],legacy);
  }
});

test('maintenance covers local drives after narrower roots, never UNC or a different account',async t=>{
  const drive=key('<local-disk>');
  const {cfg,advertise}=await fixture(t,[drive,root]);
  const yes=async()=>true;
  for (const cwd of ['/', '/home/user','C:/','D:/Logs','E:\\Users\\owner','\\\\?\\F:\\','\\\\?\\F:\\Temp']) {
    assert.deepEqual(await workspaceKeys(cfg,await workspaceEvidence(cfg,cwd,yes)),[drive],cwd);
  }
  assert.deepEqual(await workspaceKeys(cfg,await workspaceEvidence(cfg,'/srv/repo/app',()=>assert.fail())),[root]);
  for (const share of ['//host/share/backup','\\\\?\\UNC\\Host\\Share','\\\\team\\share\\dir']) {
    assert.deepEqual(await workspaceKeys(cfg,await workspaceEvidence(cfg,share,()=>assert.fail())),[]);
  }
  assert.deepEqual(await workspaceKeys(cfg,await workspaceEvidence(cfg,'X:/Data',async()=>false)),[]);
  const pending=await workspaceEvidence(cfg,'/',yes);
  await advertise({instance_id:'another'});
  assert.equal(await workspaceKeys(cfg,pending),undefined);
  for (const patch of [{client_type:'manual'},{purpose:'resume'},{session_id:'ses_only'}]) {
    await advertise(patch);
    assert.equal(await workspaceEvidence(cfg,'/',yes),undefined);
  }
});

test('maintenance checks mapped Windows drives using only a validated drive letter',async()=>{
  for (const [kind,expected] of [['Removable',true],['Fixed',true],['Network',false],['Unknown',false]]) {
    const result=await localDrive('d:/private/documents','win32',async(exe,args,opts)=>{
      assert.match(exe,/powershell\.exe$/);
      assert.match(args.at(-1),/::new\('d'\)/);
      assert.doesNotMatch(JSON.stringify(args),/private|documents/);
      assert.ok(opts.windowsHide && opts.timeout);
      return {stdout:kind+'\r\n'};
    });
    assert.equal(result,expected);
  }
  assert.equal(await localDrive('X:/physical','win32',async()=>{throw new Error('unavailable');}),false);
  assert.equal(await localDrive('//host/share','win32',async()=>({stdout:'Fixed'})),false);
});

test('maintenance uses the most specific POSIX mount and leaves unknown volumes unassigned',async()=>{
  const linux=async path=>{
    assert.equal(path,'/proc/self/mountinfo');
    return '101 33 0:53 / / rw - ext4 /dev/ssd rw\n'+
      '102 33 0:54 / /media/Shared\\040Drive rw - cifs //host/share rw\n'+
      '103 33 0:55 / /media/Shared\\040Drive/usb rw - exfat /dev/usb rw\n'+
      '104 33 0:56 / /nfs rw - nfs4 example:/ rw\n';
  };
  for (const [path,expected] of [['/',true],['/media/Shared Drive',false],['/media/Shared Drive/dir',false],
    ['/media/Shared Drive/usb/photo',true],['/nfs/team',false],['/nfs-local/docs',true]]) {
    assert.equal(await localDrive(path,'linux',undefined,linux),expected,path);
  }
  const mac=async()=>({stdout:'/dev/disk2s1 on / (apfs, sealed, local, read-only)\n'+
    '//host/share on /Volumes/Network (smbfs, nodev, nosuid)\n/dev/disk3 on /Volumes/USB (exfat, local)\n'});
  assert.equal(await localDrive('/Volumes/USB','darwin',mac),true);
  assert.equal(await localDrive('/Volumes/Network/tmp','darwin',mac),false);
  assert.equal(await localDrive('/srv','linux',undefined,async()=>''),false);
});
