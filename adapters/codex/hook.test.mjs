import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from './hooks/session-start.mjs';
const event = { session_id: '00000000-0000-4000-8000-000000000001', cwd: '/private/project', transcript_path: '/private/transcript' };
const cfg = { baseUrl: 'https://pcp.example.test', deviceId: 'device' };
test('create once; resume only probes the canonical key', async () => {
  const codexHome = await mkdtemp(join(tmpdir(),'pcp-title-'));
  const config = {...cfg,codexHome};
  let posts = 0;
  const request = async (url, opts) => {
    if (opts.method === 'GET') {
      assert.equal(decodeURIComponent(url.pathname), `/api/v1/manager/sessions/by-key/device:codex:${event.session_id}`);
      return Response.json(posts ? {found:true, session_id:'ses_1'} : {found:false});
    }
    assert.deepEqual(JSON.parse(opts.body), { external_key:`device:codex:${event.session_id}`, agent_name:'codex', device_id:'device', title:'Repair PCP registration', mode:'wild' });
    posts++;
    return Response.json({success:true, session_id:'ses_1'});
  };
  assert.equal(await register(event,config,'example',request),'');
  await atomic(join(codexHome,'session_index.jsonl'),JSON.stringify({id:event.session_id,thread_name:'Repair PCP registration'}));
  for (let i=0; i<2; i++) assert.equal(await register(event, config, 'example', request), 'ses_1');
  await rm(codexHome,{recursive:true});
  assert.equal(posts, 1);
});
test('failed lookup never creates a session', async () => {
  await assert.rejects(register(event, cfg, 'example', async (_, opts) => {
    assert.equal(opts.method, 'GET'); return new Response(null, {status:403});
  }), /403/);
});

import { reporter, syncState } from './hooks/presence.mjs';
test('only an acknowledged push matching the actual source and target is synced', async () => {
  const row = {file:'local', fingerprint:'3:123', pcp:{sessionID:'ses',fingerprint:'3:123'}};
  const current = async () => ({size:3,mtimeMs:123});
  assert.equal(await syncState(row,'ses',current),'synced');
  assert.equal(await syncState(row,'other',current),'unsynced');
  assert.equal(await syncState(row,'ses',async()=>({size:4,mtimeMs:123})),'unsynced');
  assert.equal(await syncState({...row, missing:true},'ses',current),'unsynced');
});
test('a reporter claims once, retries a failed start, and closes the same lease',async()=>{
  const calls=[];
  const beat=reporter(cfg,'example','device:codex:id','codex','test-run',async (_,opts)=>{
    calls.push(JSON.parse(opts.body));return new Response(null,{status:calls.length===1?503:204});
  });
  for(const state of ['synced','unsynced','synced','closed']) await beat(state);
  assert.deepEqual(calls.map(c=>c.start),[true,true,false,false]);
  assert.ok(calls.every(c=>c.run==='test-run'));
});

import { PcpPresence } from './opencode.mjs';
test('OpenCode selection reuses imported Codex identity; disposal closes its lease', async () => {
  const events=[];
  const plugin=await PcpPresence({directory:'/repo',client:{session:{get:async()=>({data:{id:'oc'}})}}},{
    settings:async()=>({config:cfg,token:'fake'}), indexEntries:async()=>[{imported:{sessionID:'oc'},kind:'codex',nativeID:'origin',device:'other-device'}],
    request:async(url,opts)=>{
      if(opts.method==='GET') { assert.match(decodeURIComponent(url.pathname),/other-device:codex:origin$/);return Response.json({found:true,session_id:'ses1'}); }
      events.push(JSON.parse(opts.body));return new Response(null,{status:204});
    },
  });
  await plugin.event({event:{type:'tui.session.select',properties:{sessionID:'oc'}}});
  await plugin.dispose();
  assert.deepEqual(events.map(e=>[e.reporter,e.state,e.start]),[['opencode','unsynced',true],['opencode','closed',false]]);
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic } from './lib/instance.mjs';
import { refreshActivity, trackActivity } from './lib/bound-presence.mjs';

// These fixtures model an open Linux writer, including its activity directory.
// Windows prompt and recovery fixtures live in windows-presence.test.mjs.
const writerPlatform = { platform: 'linux' };

test('presence follows completed, resumed and aborted turns even when hooks are missed, then closes a vanished writer', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'pcp-turn-presence-'));
  const config = { ...cfg, stateDir, token: 'fixture' };
  const id = event.session_id, file = join(stateDir, 'rollout.jsonl');
  const calls = [];
  let live = true;
  const refresh = () => refreshActivity(config, id, { instance_id: 'test' }, async (_, opts) => {
    calls.push(JSON.parse(opts.body).lease);
    return Response.json({ lease_accepted: true });
  }, { ...writerPlatform, writerIsLive: () => live });
  const marker = (type, at) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at), payload: { type } });
  try {
    await atomic(join(stateDir, 'activity', `${id}.json`), JSON.stringify({ run: id, owner: {}, activity: 'working', changedAt: 2000 }));
    await atomic(join(stateDir, 'sessions', `${id}.json`), JSON.stringify({ transcript_path: file }));
    const rows = [];
    for (const [index, type] of ['task_complete', 'task_complete', 'task_started', 'turn_aborted', 'turn_started', 'turn_completed'].entries()) {
      rows.push(marker(type, 1000 + index * 2000));
      await atomic(file, rows.join('\n') + '\n{"incomplete":');
      await refresh();
    }
    assert.deepEqual(calls.map(c => c.activity), ['working', 'idle', 'working', 'idle', 'working', 'idle']);
    live = false;
    await refresh();
    await refresh();
    assert.equal(calls.length, 7);
    assert.deepEqual(calls.at(-1), { run: id, start: false, state: 'closed' });
    live = true;
    await trackActivity(config, { ...event, hook_event_name: 'UserPromptSubmit' }, undefined, undefined, writerPlatform);
    await refresh();
    assert.notEqual(calls.at(-1).run, id);
    assert.equal(calls.at(-1).start, true);
    assert.equal(calls.at(-1).activity, 'working');
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('bound Codex publishes only verified live leases and retains a completion across a network failure', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'pcp-bound-presence-'));
  const config = { ...cfg, stateDir, token: 'fixture' };
  const id = event.session_id;
  const activityFile = join(stateDir, 'activity', `${id}.json`);
  const run = '601101fa-81ad-4aa5-9cc6-bd4f4a90f53b';
  const settings = { instance_id: 'test' };
  const calls = [];
  let live = false, fail = false;
  const request = async (_, opts) => {
    calls.push(JSON.parse(opts.body));
    return fail ? new Response(null, { status: 503 }) : Response.json({ lease_accepted: true });
  };
  const refresh = () => refreshActivity(config, id, settings, request, { ...writerPlatform, writerIsLive: () => live });
  try {
    await atomic(activityFile, JSON.stringify({ run, owner: {}, activity: 'working' }));
    await refresh();
    assert.equal(calls.length, 0);
    live = true;
    await refresh();
    assert.deepEqual(calls[0].lease, { run, start: true, state: 'unsynced', activity: 'working' });
    await trackActivity(config, { ...event, hook_event_name: 'Stop', turn_id: 'turn-1' }, undefined, undefined, writerPlatform);
    fail = true;
    await assert.rejects(refresh(), /503/);
    fail = false;
    await refresh();
    assert.deepEqual(calls[1], calls[2]);
    assert.deepEqual(calls[2].completions, ['turn-1']);
    assert.equal(calls[2].lease.activity, 'idle');
    await trackActivity(config, { ...event, hook_event_name: 'SessionEnd' }, undefined, undefined, writerPlatform);
    live = false;
    await refresh();
    assert.deepEqual(calls[3].lease, { run, start: false, state: 'closed' });
    assert.deepEqual(calls[3].completions, []);
    await refresh();
    assert.equal(calls.length, 4);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('OpenCode reports work immediately and emits one completion for a busy-to-idle transition', async () => {
  const sent = [];
  const plugin = await PcpPresence({ directory: '/repo', client: { session: { get: async () => ({ data: { id: 'oc' } }) } } }, {
    settings: async () => ({ config: cfg, token: 'fake' }), indexEntries: async () => [],
    request: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ found: true, session_id: 'ses1' });
      sent.push(JSON.parse(opts.body));
      return new Response(null, { status: 204 });
    },
  });
  const publish = (type, status) => plugin.event({ event: { type, properties: { sessionID: 'oc', status: { type: status } } } });
  await publish('tui.session.select');
  await publish('session.status', 'busy');
  await publish('session.status', 'idle');
  await publish('session.idle');
  await plugin.dispose();
  assert.deepEqual(sent.map(call => call.activity), ['idle', 'working', 'idle', undefined]);
  assert.equal(sent.filter(call => call.completion_id).length, 1);
});
