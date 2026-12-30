import {test} from 'node:test';
import assert from 'node:assert/strict';
import plugin from './contextshare/index.js';
import {fixture} from './v2-fixture.mjs';
import {v2Messages} from './v2-messages.mjs';
import {openCodeSnapshot} from './stats-events.mjs';

const sessionID = 'ses_fixture_v2';

test('2.6.4 dispatch, first-token, stream end and tool execution are separate measurements', () => {
  const {events, messages} = openCodeSnapshot(sessionID,v2Messages(sessionID,fixture));
  assert.deepEqual(messages.map(m => m.content),['Test the changes.','All tests passed.']);
  assert.deepEqual(events.filter(e => e.usage).map(e => e.usage),[
    {input:145,output:45,reasoning:5,cached:15,total:190},
    {input:119,output:24,reasoning:4,cached:12,total:143},
  ]);
  assert.deepEqual(events.filter(e => e.action).map(e => [e.action,e.end_ms-e.start_ms]),[
    ['model_wait',160],['streaming',120],['model_wait',130],['streaming',150],
  ]);
  const tools = events.filter(e => e.kind === 'tool');
  assert.deepEqual(tools.map(e => [e.detail.name,e.end_ms-e.start_ms]),[['shell',500],['websearch',530]]);
  assert.deepEqual(tools[0].detail.commands,['cd','python -m pytest','npm run dev']);
  assert.equal(tools[1].detail.sources,undefined);
  assert.equal(events[0].state,'complete');
  assert.equal(events[0].end_ms-events[0].start_ms,1160);
  assert.equal(tools[0].message_key,messages[0].external_id);
  assert.doesNotMatch(JSON.stringify({events,messages}),/sensitive/);
});

test('2.6.4 keeps standalone shell timing and partial assistant clocks honest', () => {
  const {events} = openCodeSnapshot(sessionID,v2Messages(sessionID,[
    fixture[0],
    {id:'msg_shell',type:'shell',status:'exited',exit:1,command:'npm test',
      time:{created:1797700000001,completed:1797700000009}},
    {...fixture[4],time:{created:1797700000010,completed:1797700000150}},
    {...fixture[5],outcome:'interrupted'},
  ]));
  const shell = events.find(e => e.kind === 'tool');
  assert.equal(shell.state,'failed');
  assert.equal(shell.end_ms-shell.start_ms,8);
  assert.deepEqual(shell.detail.commands,['npm test']);
  assert.equal(events[0].state,'cancelled');
  assert.deepEqual(events.filter(e => e.kind === 'model').map(e => e.action),['response_elapsed']);
});

test('a compacted window keeps tool-only steps with the visible reply in that execution', () => {
  const compaction = {id:'msg_compact',type:'compaction',status:'completed',reason:'auto',
    time:{created:1797700000001},summary:'sensitive summary',tokens:fixture[4].tokens};
  const during = openCodeSnapshot(sessionID,v2Messages(sessionID,[compaction,fixture[3]]));
  assert.equal(during.events.length,0);
  const after = openCodeSnapshot(sessionID,v2Messages(sessionID,[compaction,...fixture.slice(3)]));
  assert.equal(after.messages.length,1);
  assert.ok(after.events.every(e => e.message_key === after.messages[0].external_id));
  assert.equal(after.events.filter(e => e.usage).length,3);
  assert.equal(after.events.filter(e => e.kind === 'tool').length,2);
  assert.doesNotMatch(JSON.stringify(after),/sensitive/);
  const next = openCodeSnapshot(sessionID,v2Messages(sessionID,[compaction,fixture[3],fixture[5],fixture[0]]));
  assert.ok(next.events.every(e => e.kind !== 'tool'));
});

test('2.6.4 Promise plugin setup injects system text, captures a structured result and closes the same run',async () => {
  const sessions = [];
  let contextHook, toolHook, beforeHook, stopped=0, signal, finish;
  const recorded = new Promise(resolve => {finish = resolve;});
  const registration = {dispose:async () => {stopped++;}};
  const ctx = {
    location:{directory:'project'},
    session:{
      get:async input => {assert.deepEqual(input,{sessionID});return {id:sessionID,location:{directory:'directory'}};},
      context:async input => {assert.deepEqual(input,{sessionID});return fixture;},
      hook:async (name, cb) => {assert.equal(name,'context');contextHook=cb;return registration;},
    },
    tool:{hook:async (name,cb) => {
      if (name === 'execute.before') beforeHook=cb;
      else {assert.equal(name,'execute.after');toolHook=cb;}
      return registration;
    }},
    event:{subscribe:async function* (options) {
      signal=options.signal;
      assert.ok(options.types.includes('session.execution.succeeded'));
      await ready;
      yield {type:'session.execution.succeeded',data:{sessionID}};
    }},
  };
  let trigger;
  const ready = new Promise(resolve => {trigger = resolve;});
  assert.equal(plugin.id,'contextshare');
  const cleanup = await plugin.setup(ctx,{
    task:async params => {sessions.push(params);return '<pcp_context>Shared goals</pcp_context>';},
    scope:async () => 'scope',
    record:async (client,id) => finish(await client.session.messages({path:{id}},'scope')),
  });
  const input = {sessionID,system:[]};
  await contextHook(input);
  assert.deepEqual(input.system,[{type:'text',text:'<pcp_context>Shared goals</pcp_context>'}]);
  assert.equal(sessions[0].cwd,'directory');
  await toolHook({sessionID,messageID:'msg_d',id:'call_2',tool:'websearch',status:'completed',
    result:{output:[{url:'https://opencode.ai/docs/plugins/?token=sensitive',title:'sensitive-title',content:'sensitive-content'},
      {url:'https://localhost/sensitive'}]}});
  const nested = {sessionID,messageID:'msg_d',id:'nested',codemode:true,tool:'shell',
    input:{command:'ls sensitive-path'}};
  beforeHook(nested);
  await toolHook({...nested,status:'completed'});
  trigger();
  const snapshot = openCodeSnapshot(sessionID,(await recorded).data);
  assert.deepEqual(snapshot.events.find(e => e.detail?.name === 'websearch').detail.sources,['https://opencode.ai/docs/plugins/']);
  const child = snapshot.events.find(e => e.detail?.commands?.[0] === 'ls');
  assert.ok(child.end_ms >= child.start_ms);
  assert.doesNotMatch(JSON.stringify(snapshot),/sensitive/);
  await cleanup();
  assert.equal(signal.aborted,true);
  assert.equal(stopped,3);
  assert.deepEqual(sessions.at(-1),{adapter:'opencode',id:sessionID,end:true});
});

test('standalone CLI cleanup drains the last scheduled snapshot while its writer is active',async () => {
  const order = [];
  let contextHook;
  const off = {dispose:async () => {}};
  const run = Promise.withResolvers();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const cleanup = await plugin.setup({
    location:{directory:'project'},
    session:{
      get:async () => ({id:sessionID}),
      hook:async (_name,callback) => {contextHook=callback;return off;},
    },
    tool:{hook:async () => off},
    event:{subscribe:async function* () {
      await run.promise;
      yield {type:'session.execution.succeeded',data:{sessionID}};
    }},
  },{
    task:async ({end}) => {order.push(end ? 'end' : 'start');},
    record:async (_client,_id,{active}) => {
      started.resolve();
      await release.promise;
      order.push(active() ? 'recorded' : 'dropped');
    },
  });
  await contextHook({sessionID,system:[]});
  run.resolve();
  await started.promise;
  const closing = cleanup();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order,['start']);
  release.resolve();
  await closing;
  assert.deepEqual(order,['start','recorded','end']);
});

test('compaction refreshes only one session and archiving cancels only that writer', async () => {
  const other = 'ses_fixture_other';
  const calls = [], recordings = [];
  const off = {dispose:async () => {}};
  const start = Promise.withResolvers(), done = Promise.withResolvers(), release = Promise.withResolvers();
  let context;
  const read = id => context({sessionID:id,system:[]});
  const cleanup = await plugin.setup({
    location:{directory:'project'},
    session:{
      get:async ({sessionID:id}) => ({id,parentID:'parent'}),
      hook:async (_name,callback) => {context=callback; return off;},
    },
    tool:{hook:async () => off},
    event:{subscribe:async function* () {
      await start.promise;
      yield {type:'session.compaction.ended',data:{sessionID}};
      await read(other);
      await read(sessionID);
      yield {type:'session.step.ended',data:{sessionID}};
      yield {type:'session.execution.failed',data:{sessionID:other}};
      yield {type:'session.archived',data:{sessionID}};
      yield {type:'session.deleted',data:{sessionID}};
      yield {type:'session.execution.succeeded',data:{sessionID}};
      done.resolve();
    }},
  },{
    task:async input => {calls.push(input);},
    record:async (_client,id,{active}) => {
      recordings.push({id,active});
      await release.promise;
    },
  });
  await read(sessionID);
  await read(other);
  start.resolve();
  await done.promise;
  assert.deepEqual(calls.slice(0,4).map(({id,reset}) => [id,reset]),[
    [sessionID,true],[other,true],[other,false],[sessionID,true],
  ]);
  assert.deepEqual(calls.slice(4),[{adapter:'opencode',id:sessionID,end:true}]);
  assert.deepEqual(recordings.map(({id,active}) => [id,active()]),[[sessionID,false],[other,true]]);
  release.resolve();
  await cleanup();
  assert.deepEqual(calls.slice(5),[{adapter:'opencode',id:other,end:true}]);
});
