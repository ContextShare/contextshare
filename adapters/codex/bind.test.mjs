import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './adapter-fixture.mjs';
import { createHash } from 'node:crypto';
import { bind } from './lib/bind.mjs';
const config={schema_version:1,model:null,reasoning_effort:null,sync_enabled:true,poll_seconds:30};
test('browser approval activates a device-only secret, preserves local provider and survives poll outage', async t => {
  const root=await temporaryDirectory(t, 'pcp-bind-'),file=join(root,'instance.json');
  const oldHome=process.env.CODEX_HOME,oldState=process.env.PCP_STATE_DIR;
  process.env.CODEX_HOME=join(root,'codex');process.env.PCP_STATE_DIR=join(root,'state');
  await mkdir(process.env.CODEX_HOME);await writeFile(join(process.env.CODEX_HOME,'config.toml'),'model = "fixture"\nmodel_reasoning_effort = "high"\nmodel_provider = "local"\n');
  let hash,polls=0;const output=[];
  const request=async(url,options)=>{
    const b=JSON.parse(options.body);
    if(url.endsWith('/bind/request')){assert.equal(b.token,undefined);assert.equal(b.suggested_config.model,null);assert.equal(b.suggested_config.reasoning_effort,null);hash=b.credential_hash;return Response.json({bind_id:'pbr_test',poll_code:'a'.repeat(64),expires_at:new Date(Date.now()+60000).toISOString(),approval_url:'https://pcp.test/settings/plugin-bind#bind_id=pbr_test&code=pcpb_'+'b'.repeat(64)});}
    if(url.endsWith('/bind/poll')){assert.equal(b.poll_code,'a'.repeat(64));if(++polls===1)throw Error('offline');return Response.json({state:'approved'});}
    assert.equal(createHash('sha256').update(options.headers.authorization.slice(7)).digest('hex'),hash);
    return Response.json({instance_id:'pin_test',device_id:'fixture',revision:1,config});
  };
  try{
    await bind('https://pcp.test',file,{request,openBrowser:false,wait:async()=>{},announce:text=>output.push(text)});
    const local=JSON.parse(await readFile(file));assert.match(local.token,/^pcpi_[a-f0-9]{64}$/);assert.equal(output.join('').includes(local.token),false);
    const saved = await stat(file);
    assert.ok(saved.isFile());
    // Windows stat exposes read-only attributes, not NTFS permission bits.
    if (process.platform !== 'win32') assert.equal(saved.mode & 0o777,0o600);
    assert.ok((await readFile(join(process.env.CODEX_HOME,'config.toml'),'utf8')).includes('model_provider = "local"'));
    await assert.rejects(()=>readFile(`${file}.pending`));
    assert.equal(polls,2);
    await bind('https://pcp.test',file,{request,openBrowser:false,wait:async()=>{},announce:()=>{}});assert.equal(polls,2);
  }finally{if(oldHome===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=oldHome;if(oldState===undefined)delete process.env.PCP_STATE_DIR;else process.env.PCP_STATE_DIR=oldState;}
});
