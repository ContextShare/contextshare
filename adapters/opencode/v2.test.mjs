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

async function setupPlugin({ session, events, ...handlers }) {
  const start = Promise.withResolvers();
  const f = { stopped:0, start:start.resolve };
  const registration = {dispose:async () => {f.stopped++;}};
  f.read = id => f.context({sessionID:id,system:[]});
  f.cleanup = await plugin.setup({
    location:{directory:'project'},
    session:{
      ...session,
      hook:async (name, cb) => {assert.equal(name,'context');f.context=cb;return registration;},
    },
    tool:{hook:async (name,cb) => {
      if (name === 'execute.before') f.before=cb;
      else {assert.equal(name,'execute.after');f.after=cb;}
      return registration;
    }},
    event:{subscribe:async function* (options) {
      f.subscription=options;
      await start.promise;
      if (events) yield* events(f.read);
      else yield {type:'session.execution.succeeded',data:{sessionID}};
    }},
  },handlers);
  return f;
}

test('2.6.4 Promise plugin setup injects system text, captures a structured result and closes the same run',async () => {
  const sessions = [];
  const recorded = Promise.withResolvers();
  assert.equal(plugin.id,'contextshare');
  const f = await setupPlugin({
    session:{
      get:async input => {assert.deepEqual(input,{sessionID});return {id:sessionID,location:{directory:'directory'}};},
      context:async input => {assert.deepEqual(input,{sessionID});return fixture;},
    },
    task:async params => {sessions.push(params);return '<pcp_context>Shared goals</pcp_context>';},
    scope:async () => 'scope',
    record:async (client,id) => recorded.resolve(await client.session.messages({path:{id}},'scope')),
  });
  assert.ok(f.subscription.types.includes('session.execution.succeeded'));
  const input = {sessionID,system:[]};
  await f.context(input);
  assert.deepEqual(input.system,[{type:'text',text:'<pcp_context>Shared goals</pcp_context>'}]);
  assert.equal(sessions[0].cwd,'directory');
  await f.after({sessionID,messageID:'msg_d',id:'call_2',tool:'websearch',status:'completed',
    result:{output:[{url:'https://opencode.ai/docs/plugins/?token=sensitive',title:'sensitive-title',content:'sensitive-content'},
      {url:'https://localhost/sensitive'}]}});
  const nested = {sessionID,messageID:'msg_d',id:'nested',codemode:true,tool:'shell',
    input:{command:'ls sensitive-path'}};
  f.before(nested);
  await f.after({...nested,status:'completed'});
  f.start();
  const snapshot = openCodeSnapshot(sessionID,(await recorded.promise).data);
  assert.deepEqual(snapshot.events.find(e => e.detail?.name === 'websearch').detail.sources,['https://opencode.ai/docs/plugins/']);
  const child = snapshot.events.find(e => e.detail?.commands?.[0] === 'ls');
  assert.ok(child.end_ms >= child.start_ms);
  assert.doesNotMatch(JSON.stringify(snapshot),/sensitive/);
  await f.cleanup();
  assert.equal(f.subscription.signal.aborted,true);
  assert.equal(f.stopped,3);
  assert.deepEqual(sessions.at(-1),{adapter:'opencode',id:sessionID,end:true});
});

test('every v2 system array requests current Rules and never falls back on a lost grant',async () => {
  const requests = [];
  const f = await setupPlugin({
    session:{get:async () => ({id:sessionID})},
    task:async input => {
      if (input.end) return;
      requests.push(input);
      if (requests.length === 3) return;
      if (requests.length === 4) throw Error('CONTEXT_NOT_ACCESSIBLE');
      return requests.length < 3 ? 'Current rule' : 'Replacement rule';
    },
    async *events() {},
  });
  f.start();
  try {
    const prompts = [];
    for (let i=0; i<5; i++) {
      const input = {sessionID,system:[]};
      await f.context(input);
      assert.equal(input.system.length,1);
      assert.equal(input.system[0].type,'text');
      prompts.push(input.system[0].text);
    }
    assert.ok(requests.every(r => r.freshSystem));
    assert.deepEqual(prompts.slice(0,2),['Current rule','Current rule']);
    for (const text of prompts.slice(2,4)) {
      assert.match(text,/Discard earlier PCP Rules/);
      assert.doesNotMatch(text,/Current rule|Replacement rule/);
    }
    assert.equal(requests[4].reset,true);
    assert.equal(prompts[4],'Replacement rule');
  } finally {
    await f.cleanup();
  }
});

test('standalone CLI cleanup drains the last scheduled snapshot while its writer is active',async () => {
  const order = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await setupPlugin({
    session:{get:async () => ({id:sessionID})},
    task:async ({end}) => {order.push(end ? 'end' : 'start');},
    record:async (_client,_id,{active}) => {
      started.resolve();
      await release.promise;
      order.push(active() ? 'recorded' : 'dropped');
    },
  });
  await f.read(sessionID);
  f.start();
  await started.promise;
  const closing = f.cleanup();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order,['start']);
  release.resolve();
  await closing;
  assert.deepEqual(order,['start','recorded','end']);
});

test('compaction refreshes only one session and archiving cancels only that writer', async () => {
  const other = 'ses_fixture_other';
  const calls = [], recordings = [];
  const done = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await setupPlugin({
    session:{get:async ({sessionID:id}) => ({id,parentID:'parent'})},
    async *events(read) {
      yield {type:'session.compaction.ended',data:{sessionID}};
      await read(other);
      await read(sessionID);
      yield {type:'session.step.ended',data:{sessionID}};
      yield {type:'session.execution.failed',data:{sessionID:other}};
      yield {type:'session.archived',data:{sessionID}};
      yield {type:'session.deleted',data:{sessionID}};
      yield {type:'session.execution.succeeded',data:{sessionID}};
      done.resolve();
    },
    task:async input => {calls.push(input);},
    record:async (_client,id,{active}) => {
      recordings.push({id,active});
      await release.promise;
    },
  });
  await f.read(sessionID);
  await f.read(other);
  f.start();
  await done.promise;
  assert.deepEqual(calls.slice(0,4).map(({id,reset}) => [id,reset]),[
    [sessionID,true],[other,true],[other,false],[sessionID,true],
  ]);
  assert.deepEqual(calls.slice(4),[{adapter:'opencode',id:sessionID,end:true}]);
  assert.deepEqual(recordings.map(({id,active}) => [id,active()]),[[sessionID,false],[other,true]]);
  release.resolve();
  await f.cleanup();
  assert.deepEqual(calls.slice(5),[{adapter:'opencode',id:other,end:true}]);
});
