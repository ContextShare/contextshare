import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, readlink, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyConfig } from './lib/config.mjs';
import { parseTranscript, syncTranscript, track } from './lib/transcript.mjs';
import { diagnostic, locked, observations, VERSION } from './lib/instance.mjs';
import { cycle } from './lib/poll.mjs';
const id = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef';
const config = {schema_version:1,model:'fixture-model',reasoning_effort:'high',sync_enabled:true,poll_seconds:30};
const transcript = (text='hello') => [JSON.stringify({type:'session_meta',payload:{id}}),JSON.stringify({type:'response_item',timestamp:'2026-12-03T10:00:00Z',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}})].join('\n')+'\n';
async function fixture() {
  const root = await mkdtemp(join(tmpdir(),'pcp-instance-'));
  const cfg = {codexHome:join(root,'codex'),stateDir:join(root,'state'),baseUrl:'http://localhost:3000',token:'pcpi_'+'a'.repeat(64),deviceId:'test',instanceId:'pin_test'};
  await mkdir(join(cfg.codexHome,'sessions'),{recursive:true});
  const hook={session_id:id,transcript_path:join(cfg.codexHome,'sessions',`rollout-${id}.jsonl`)};
  await writeFile(hook.transcript_path,transcript());
  return {cfg,hook};
}
test('a vanished lock returns contention while operation ENOENT still propagates',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pcp-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'session.lock'), missing=join(dir,'missing');
  // A dangling link deterministically yields EEXIST on exclusive creation
  // followed by ENOENT on inspection, without racing a timer.
  await symlink(missing,file);
  assert.equal(await locked(file,()=>assert.fail('contended operation ran')),undefined);
  assert.equal(await readlink(file),missing);
  await assert.rejects(readFile(missing),{code:'ENOENT'});
  await unlink(file);
  await assert.rejects(locked(file,()=>readFile(missing)),{code:'ENOENT',path:missing});
  assert.equal(await locked(file,()=>42),42);
});
test('an installed candidate newer than the published version never suggests a downgrade',async()=>{
  for (const [version,update_available] of [['0.4.11',false],[VERSION,false],['9.9.9',true]]) {
    const {cfg}=await fixture();
    const settings={instance_id:cfg.instanceId,device_id:cfg.deviceId,revision:1,
      config:{schema_version:1,sync_enabled:false,poll_seconds:60},release:{version,update_available}};
    await cycle(cfg,async()=>Response.json(settings));
    const updates=(await observations(cfg)).diagnostics.filter(d=>d.code==='UPDATE_AVAILABLE');
    assert.equal(updates.length,update_available?1:0);
  }
});
test('sync settings never overwrite local model, reasoning, profiles or hooks, including legacy policy',async()=>{
  const before='model = "old"\nmodel_reasoning_effort = "low"\nmodel_provider = "custom"\n[model_providers.custom]\nbase_url = "https://example.test"\n[plugins.pcp]\nenabled = true\n[profiles.work]\nmodel = "different"\n';
  const {cfg}=await fixture();const file=join(cfg.codexHome,'config.toml');await writeFile(file,before);
  const desired={instance_id:'pin_test',revision:2,config:{...config,model:null,reasoning_effort:null}};
  await applyConfig(cfg,desired);await applyConfig(cfg,desired);
  assert.equal(await readFile(file,'utf8'),before);
  assert.equal((await readdir(cfg.stateDir)).filter(x=>x.startsWith('config-backup')).length,0);
  await assert.rejects(()=>applyConfig(cfg,{...desired,revision:1}));
  // Stale servers cannot reintroduce model writes; local changes are not drift.
  await writeFile(file,before+'# local edit\n');await applyConfig(cfg,{...desired,revision:3,config});
  assert.equal(await readFile(file,'utf8'),before+'# local edit\n');
  const cached=JSON.parse(await readFile(join(cfg.stateDir,'settings.json'),'utf8'));
  assert.equal(cached.config.model,null);assert.equal(cached.config.reasoning_effort,null);
  assert.ok(!(await observations(cfg)).diagnostics.some(x=>x.code==='LOCAL_DRIFT'));
});
test('sync settings need no local model config, including symlinked configs',async()=>{
  const {cfg}=await fixture();const file=join(cfg.codexHome,'config.toml');
  const desired={instance_id:'pin_test',revision:1,config:{schema_version:1,sync_enabled:false,poll_seconds:60}};
  await applyConfig(cfg,desired);await assert.rejects(()=>readFile(file));
  const target=join(cfg.codexHome,'profile.toml');await writeFile(target,'model = "local"\n');await symlink(target,file);
  await applyConfig(cfg,{...desired,revision:2});assert.equal(await readFile(target,'utf8'),'model = "local"\n');
});
test('transcript identity validation and secret redaction exclude hidden reasoning',()=>{
  const rows=parseTranscript(transcript('credential pcpi_'+'b'.repeat(64)),id);
  assert.ok(!rows[0].content.includes('b'.repeat(64)));
  assert.deepEqual(rows,parseTranscript(transcript('credential pcpi_'+'b'.repeat(64)),id));
  assert.throws(()=>parseTranscript(transcript(),'00000000-0000-0000-0000-000000000000'));
  assert.equal(parseTranscript(transcript()+JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',channel:'analysis',content:'private'}}),id).length,1);
});
test('validated paths precede locks and outside transcripts are rejected',async()=>{
  const {cfg,hook}=await fixture();
  await assert.rejects(()=>syncTranscript(cfg,{...hook,session_id:'../../escape'}));
  await assert.rejects(()=>track(cfg,{...hook,transcript_path:'/etc/passwd'}));
});
test('retry verifies server identities; failures persist and resolve after confirmation',async()=>{
  const {cfg,hook}=await fixture();let calls=0;
  const request=async(_url,opts)=>{calls++;const body=JSON.parse(opts.body);return Response.json({verified:!!body.expected_ids,external_key:`test:codex:${id}`,session_id:'ses_test',sync:{state:'synced',source_fingerprint:body.fingerprint}});};
  await assert.rejects(()=>syncTranscript(cfg,hook,async()=>{throw Error('offline');}));
  for(let i=0;i<55;i++)await diagnostic(cfg,'UPDATE_AVAILABLE');
  assert.equal((await observations(cfg)).sync_pending,1);
  const receipt=await syncTranscript(cfg,hook,request);assert.equal(receipt.turns,1);
  assert.equal((await observations(cfg)).sync_pending,0);
  await syncTranscript(cfg,hook,request);assert.equal(calls,2);
  const localFile=join(cfg.stateDir,'receipts',`${id}.json`);
  const old=JSON.parse(await readFile(localFile));old.verified_at=0;await writeFile(localFile,JSON.stringify(old));
  await syncTranscript(cfg,hook,request);assert.equal(calls,4);
});
test('source mutation during upload never leaves a local confirmed receipt',async()=>{
  const {cfg,hook}=await fixture();let queued=false;
  const request=async(_url,opts)=>{const b=JSON.parse(opts.body);if(b.expected_ids)await writeFile(hook.transcript_path,transcript('new turn'));if(!b.messages.length&&!b.expected_ids)queued=true;return Response.json({verified:!!b.expected_ids,external_key:`test:codex:${id}`,session_id:'ses_test',sync:{state:'synced',source_fingerprint:b.fingerprint}});};
  assert.equal(await syncTranscript(cfg,hook,request),undefined);assert.equal(queued,true);
  await assert.rejects(()=>readFile(join(cfg.stateDir,'receipts',`${id}.json`)));
});
