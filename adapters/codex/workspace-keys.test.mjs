import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,rm,utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { atomic,json } from './lib/instance.mjs';
import { localDrive,workspaceEvidence,workspaceKeys } from './lib/launch.mjs';
import { lifecycleFile,runLifecycle } from './lib/lifecycle.mjs';

const key=path=>createHash('sha256').update(JSON.stringify(['pin_workspace',path])).digest('hex');
const root=key('/srv/repo');
const git=async()=>({stdout:'https://private@example.test/Owner/Repo.git\n'});

async function fixture(t,keys=[root]) {
  const dir=await mkdtemp(join(tmpdir(),'contextshare-keys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cfg={stateDir:join(dir,'state'),codexHome:join(dir,'codex'),baseUrl:'https://example.test',
    instanceId:'pin_workspace',deviceId:'win-desktop',token:'pcpi_'+'a'.repeat(64)};
  const file=join(cfg.stateDir,'settings.json');
  const settings={instance_id:cfg.instanceId,device_id:cfg.deviceId,config:{sync_enabled:true,poll_seconds:30},
    client_type:'plugin',purpose:'upload',session_id:null,workspace_roots:{version:1,keys}};
  const advertise=patch=>atomic(file,JSON.stringify({...settings,...patch}));
  await advertise();
  const id=randomUUID(), hook={session_id:id,hook_event_name:'SessionStart',cwd:'/srv/repo/private-child',task_title:'Investigate session startup'};
  const calls=[];
  async function request(url,opts) {
    assert.ok(url.endsWith('/lifecycle'));
    calls.push(JSON.parse(opts.body));
    return Response.json({session_id:'ses_workspace',task_id:'tsk_workspace',external_key:cfg.deviceId+':codex:'+id,
      lease:{expires_at:new Date(Date.now()+65_000).toISOString()}});
  }
  const run=(patch={},send=request,options={})=>runLifecycle(cfg,{...hook,...patch},send,{git,...options});
  return {cfg,id,file,advertise,calls,run,request};
}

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

test('absolute paths are required and transient, malformed or escaping paths provide no evidence',async t=>{
  const f=await fixture(t);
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

test('unsupported, stale and foreign check-ins omit even negative evidence',async t=>{
  const f=await fixture(t);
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
    assert.equal(f.calls[0].run_id,pending.runId);
    assert.equal(f.calls[0].project_key,'git:example.test/owner/repo');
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
    if (mode==='receipt') await atomic(join(f.cfg.stateDir,'receipts',f.id+'.json'),
      JSON.stringify({instance_id:f.cfg.instanceId,baseUrl:f.cfg.baseUrl}));
    await f.run(mode==='marker'?{prompt:'PCP-RESUME ses_source'}:mode==='native'?{source:'resume'}:{});
    assert.ok(!('workspace_keys' in f.calls.at(-1)),mode);
  }
});

test('a replaced enrollment or credential cannot reuse the pending workspace evidence',async t=>{
  const f=await fixture(t);
  const configFile=join(f.cfg.stateDir,'instance.json');
  await atomic(configFile,JSON.stringify(f.cfg));
  f.cfg.configFile=configFile;
  const draft=await f.run({task_title:undefined});
  assert.deepEqual(draft.workspaceEvidence.keys,[root]);
  await atomic(configFile,JSON.stringify({...f.cfg,token:'pcpi_'+'b'.repeat(64)}));
  await f.run({cwd:undefined,hook_event_name:'UserPromptSubmit'});
  assert.ok(!('workspace_keys' in f.calls[0]));
});

test('a watcher title retry rechecks the advertised roots and never guesses a checkout from its own cwd',async t=>{
  const f=await fixture(t);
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
