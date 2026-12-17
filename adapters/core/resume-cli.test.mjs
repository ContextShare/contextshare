import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const exec=promisify(execFile);
test('installed helper resumes the selected native ID, and hands off the same remote session on a different device',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'pcp-adapter-host-'));
  const id='12345678-1234-4234-8234-123456789012', key=`origin:codex:${id}`;
  const transcript='# PCP transcript\n\n### @user\n\nRemember the pear tree.\n';
  const server=http.createServer((req,res)=>{
    const lookup='/api/v1/manager/sessions/by-key/'+encodeURIComponent(key);
    const token=req.headers.authorization;
    if (req.method==='GET'&&req.url===lookup&&token==='Bearer manager') return res.end(JSON.stringify({found:true,session_id:'ses_x',external_key:key,visible_message_count:1}));
    if (req.method==='POST'&&req.url==='/api/v1/manager/sessions/ses_x/tokens'&&token==='Bearer manager') return res.end(JSON.stringify({session_id:'ses_x',purpose:'resume',token_id:'resume_fixture',access_token:'temporary',expires_at:new Date(Date.now()+3600000).toISOString()}));
    if (req.url==='/r/ses_x/transcript'&&token==='Bearer temporary'){res.setHeader('content-type','text/markdown');return res.end(transcript+'\x1b\x07\x9b')}
    res.writeHead(403).end();
  });
  try {
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    const tokenFile=join(dir,'token'), config=join(dir,'config.json'); await writeFile(tokenFile,'manager',{mode:0o600});
    const settings={baseUrl:`http://127.0.0.1:${server.address().port}`,tokenFile,deviceId:'origin'};
    await writeFile(config,JSON.stringify(settings));
    await exec('sh',[fileURLToPath(new URL('./install.sh',import.meta.url)),dir]);
    const cli=join(dir,'bin/pcp-resume');
    await writeFile(join(dir,'bin/codex'),'#!/bin/sh\nprintf "%s\\n" "$@"\n',{mode:0o755});
    const opts={env:{...process.env,PATH:join(dir,'bin')+':'+process.env.PATH}};
    const args=['--key',key,'--config',config];
    assert.equal((await exec(cli,[...args,'--native'],opts)).stdout,`resume\n${id}\n`);
    await writeFile(config,JSON.stringify({...settings,deviceId:'destination'}));
    await assert.rejects(exec(cli,[...args,'--native'],opts),/origin device/);
    assert.equal((await exec(cli,args,opts)).stdout,transcript);
    const out=join(dir,'context.md');
    await assert.rejects(exec(cli,[...args,'--output',out],opts),/Unknown option/);
    await assert.rejects(readFile(out),{code:'ENOENT'});
  } finally { server.closeAllConnections();await new Promise(r=>server.close(r)); await rm(dir,{recursive:true,force:true}); }
});
