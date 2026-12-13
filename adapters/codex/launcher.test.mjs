import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { launcherServer } from './bin/pcp-launcher.mjs';
import { openTerminal } from './lib/native-launch.mjs';

test('loopback requests require the exact PCP origin, local host and a single ticket',async t=>{
  const origin='https://pcp.example', ticket='a'.repeat(64);
  let release,signal;
  const started=new Promise(resolve=>{signal=resolve;});
  const server=launcherServer(origin,async()=>({instance_id:'mine'}),async value=>{
    assert.equal(value,ticket);
    signal();
    await new Promise(resolve=>{release=resolve;});
    return {session_id:'ses_test'};
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{release?.();server.close();server.closeAllConnections();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const launch=payload=>fetch(`${base}/launch`,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(payload)});
  const options=await fetch(`${base}/launch`,{method:'OPTIONS',headers:{origin}});
  assert.equal(options.status,204);
  assert.equal(options.headers.get('access-control-allow-origin'),origin);
  assert.equal(options.headers.get('access-control-allow-private-network'),'true');
  assert.equal((await fetch(`${base}/detect`,{headers:{origin:origin+'.evil'}})).status,403);
  assert.equal((await fetch(`${base}/detect`)).status,403);
  const impostor=get(`${base}/detect`,{headers:{origin,host:'pcp.example'}});
  const [rejected]=await once(impostor,'response');
  assert.equal(rejected.statusCode,403);
  rejected.resume();
  assert.equal((await fetch(`${base}/detect`,{headers:{origin}})).status,200);
  assert.equal((await launch({ticket,command:'codex'})).status,400);
  assert.equal((await launch({ticket:'bad'})).status,400);
  assert.equal((await launch({ticket:'a'.repeat(512)})).status,413);
  const first=launch({ticket});
  await started;
  assert.equal((await launch({ticket})).status,409);
  release();
  assert.equal((await first).status,200);
});

test('report immediate terminal failures',async()=>{
  await assert.rejects(openTerminal(process.cwd(),'id','codex','pcp-missing-terminal'),{code:'ENOENT'});
  if(process.platform==='linux')await assert.rejects(openTerminal(process.cwd(),'id','codex','/bin/false'),/TERMINAL_EXITED/);
});
