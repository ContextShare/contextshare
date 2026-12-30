import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomic} from '../codex/lib/instance.mjs';
import {contextWriter} from '../codex/lib/context.mjs';
import {configureStats} from '../codex/lib/stats-sync.mjs';
import {statsHash} from '../codex/lib/session-stats.mjs';
import {syncOpenCode} from './stats-sync.mjs';
import {ContextShareStats} from './contextshare-stats.mjs';
import {fixture as windowV2} from './v2-fixture.mjs';
import {v2Messages} from './v2-messages.mjs';

const id = 'ses_native123';
const start = 1788832800000;
const write = (path, data) => atomic(path, JSON.stringify(data));
function records(n = 1) {
  return Array.from({length:n}, (_,i) => {
    const messageID = 'msg_' + i;
    const part = {id:'part_'+i,sessionID:id,messageID};
    return {info:{id:messageID,role:i ? 'assistant' : 'user',parentID:'msg_0',sessionID:id,finish:'stop',
        time:{created:start,completed:start+120}, tokens:{input:1,output:3,total:4}},
      parts:[{...part,type:'text',text:'prompt-or-reply-' + i},
        ...(i ? [{...part,id:'bash_'+i,type:'tool',tool:'bash',state:{
          status:'completed',input:{command:'ls private-path'},time:{start,end:start+100}}}] : [])]};
  });
}

async function fixture(t, n = 2) {
  const stateDir = await mkdtemp(join(tmpdir(),'contextshare-opencode-'));
  t.after(() => rm(stateDir,{recursive:true,force:true}));
  const cfg = {stateDir, baseUrl:'https://contextshare.example',token:'pcpi_'+'1'.repeat(64),
    configFile:join(stateDir,'instance.json')};
  const settings = {instance_id:'test_instance',device_id:'test_device',revision:1,config:{sync_enabled:true},
    purpose:'upload',client_type:'plugin',session_id:null};
  const binding = {session_id:'ses_remote',task_id:'tsk_remote',external_key:settings.device_id+':opencode:'+id};
  const state = {run_id:randomUUID(),native_id:id,adapter:'opencode',registered:true,binding};
  state.writer = contextWriter(cfg,['opencode',id,state.run_id,binding.session_id,binding.task_id,binding.external_key]);
  const statePath = join(stateDir,'opencode',id+'.json');
  const settingsPath = join(stateDir,'settings.json');
  await write(cfg.configFile,cfg);
  await write(settingsPath,settings);
  await write(statePath,state);
  await configureStats(cfg,'on');
  const f = {cfg,settings,settingsPath,binding,state,statePath,session:{id},calls:[],reads:0,records:records(n)};
  const client = {session:{
    get:async ({path}) => {f.reads++; assert.equal(path.id,id);return {data:f.session};},
    messages:async ({path}) => {f.reads++;assert.equal(path.id,id);return {data:f.records};},
  }};
  const request = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.adapter,'opencode');
    assert.equal(body.native_id,id);
    assert.equal(body.run_id,state.run_id);
    assert.equal(options.headers.authorization,'Bearer '+cfg.token);
    assert.equal(options.redirect,'error');
    const route = url.split('/').at(-1);
    f.calls.push({route,body});
    const answer = await f.intercept?.(route,body);
    if (answer) return answer;
    if (route === 'lifecycle') return Response.json({...binding,lease:{run_id:state.run_id,
      expires_at:new Date(Date.now()+65_000).toISOString()}});
    if (route === 'sync') {
      const verified = !!body.expected_ids;
      return Response.json({...binding,verified,sync:{state:verified?'synced':'queued',provider:'opencode',
        device_id:settings.device_id,source_fingerprint:body.fingerprint},
        stats_version:1,stats_timing_version:1,stats_detail_version:1,...f.receipt});
    }
    assert.equal(route,'session-stats');
    assert.ok(Buffer.byteLength(options.body) <= 256*1024);
    assert.doesNotMatch(options.body,/prompt-or-reply|private-path/);
    return Response.json({accepted:body.events.length});
  };
  f.run = () => syncOpenCode(client,id,{configFile:cfg.configFile,request});
  return f;
}

test('verify every anchor, paginate both APIs, and submit only new rows on subsequent idle events', async t => {
  const f = await fixture(t,53);
  assert.deepEqual(await f.run(),{synced:true,stats:'confirmed'});
  const sync = f.calls.filter(c => c.route === 'sync').map(c => c.body);
  assert.deepEqual(sync.map(b => b.messages.length),[50,3,0]);
  const messages = sync.flatMap(b => b.messages);
  const receipt = sync.at(-1);
  assert.deepEqual(receipt.expected_ids,messages.map(m => m.external_id));
  assert.equal(receipt.expected_hash,statsHash(messages.map(m => [m.external_id,m.role,m.content])));
  const stats = f.calls.filter(c => c.route === 'session-stats').map(c => c.body);
  assert.equal(stats.length,2);
  assert.ok(stats.every(b => b.fingerprint === receipt.fingerprint &&
    b.events.every(e => receipt.expected_ids.includes(e.message_key))));
  assert.ok(stats[0].events.some(e => e.detail?.commands?.[0] === 'ls'));
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls,[]);
  f.records = records(54);
  await f.run();
  assert.equal(f.calls.find(c => c.route === 'sync').body.messages.length,1);
  assert.equal(f.calls.at(-1).body.events.length,3);
  const checkpoint = await readFile(join(f.cfg.stateDir,'opencode',id+'.stats.json'),'utf8');
  assert.doesNotMatch(checkpoint,/prompt-or-reply|private-path|pcpi_|test_device|msg_/);
});

test('no consent, invalid enrollment or changed local writer prevents reads and network', async t => {
  const f = await fixture(t);
  await configureStats(f.cfg,'off');
  await f.run();
  await configureStats(f.cfg,'on');
  for (const change of [{device_id:'other'},{instance_id:'other'},{config:{sync_enabled:false}},
    {purpose:'read'},{session_id:'ses_bound'}]) {
    await write(f.settingsPath,{...f.settings,...change});
    await f.run();
  }
  await write(f.settingsPath,f.settings);
  for (const change of [{adapter:'codex'}, {native_id:'ses_other'}, {registered:false}, {run_id:randomUUID()},
    {binding:{...f.binding,task_id:'tsk_other'}}, {writer:null}]) {
    await write(f.statePath,{...f.state,...change});
    await f.run();
  }
  assert.equal(f.reads,0);
  assert.deepEqual(f.calls,[]);
});

test('skip imports, archived sessions and mismatched SDK data', async t => {
  const f = await fixture(t);
  for (const session of [{id:'ses_other'}, {id,metadata:{imported:{source:'codex'}}}, {id,time:{archived:start}}]) {
    f.session = session;
    await f.run();
  }
  assert.equal(f.reads,3);
  assert.deepEqual(f.calls,[]);
});

test('renew only the same expired lease and stop on retired, replaced or stale writers', async t => {
  const f = await fixture(t);
  const expired = () => Response.json({code:'SESSION_LOCK_REQUIRED'},{status:409});
  f.intercept = (_,b) => b.action === 'heartbeat' ? expired() :
    Response.json({code:'SESSION_RUN_ENDED'},{status:409});
  await assert.rejects(f.run(),{code:'SESSION_RUN_ENDED'});
  assert.deepEqual(f.calls.map(c => c.body.action),['heartbeat','start']);
  f.intercept = () => Response.json({...f.binding,lease:{run_id:randomUUID(),expires_at:new Date(Date.now()+60000)}});
  await assert.rejects(f.run(),/LEASE_REJECTED/);
  f.intercept = () => Response.json({...f.binding,lease:{run_id:f.state.run_id,expires_at:new Date(start)}});
  await assert.rejects(f.run(),/LEASE_REJECTED/);
  assert.ok(f.calls.every(c => c.route === 'lifecycle'));
  f.intercept = (_,b) => b.action === 'heartbeat' ? expired() : undefined;
  assert.deepEqual(await f.run(),{synced:true,stats:'confirmed'});
});

test('changing the connection, run or consent during sync prevents Stats', async t => {
  for (const change of [
    f => write(f.cfg.configFile,{...f.cfg,baseUrl:'https://changed.example'}),
    f => write(f.statePath,{...f.state,run_id:randomUUID()}),
    f => configureStats(f.cfg,'off').then(() => undefined),
    f => configureStats(f.cfg,'on').then(() => undefined),
  ]) {
    const f = await fixture(t);
    f.intercept = (_,b) => b.expected_ids && change(f);
    await assert.rejects(f.run(),/REGISTRATION_CHANGED/);
    assert.ok(f.calls.every(c => c.route !== 'session-stats'));
  }
});

test('require the exact receipt and omit unnegotiated actions and details', async t => {
  const f = await fixture(t);
  for (const value of [{verified:false},{sync:{state:'synced',device_id:'other'}},{external_key:'another'}]) {
    f.receipt = value;
    await assert.rejects(f.run(),/UNVERIFIED|SYNC_REJECTED/);
  }
  f.receipt = {stats_version:undefined};
  assert.deepEqual(await f.run(),{synced:true,stats:'unsupported'});
  assert.ok(f.calls.every(c => c.route !== 'session-stats'));
  f.receipt = {stats_detail_version:undefined,stats_timing_version:undefined};
  await f.run();
  assert.ok(f.calls.at(-1).body.events.every(e => !e.detail && !e.action));
  f.receipt = {};
  await f.run();
  assert.ok(f.calls.at(-1).body.events.some(e => e.action === 'response_elapsed'));
});

test('an optional Stats failure resumes without replaying transcript or accepted batches', async t => {
  const f = await fixture(t,55);
  let pages = 0;
  f.intercept = route => route === 'session-stats' && ++pages === 2 ? Response.json({accepted:0}) : undefined;
  await assert.rejects(f.run(),/STATS_UNCONFIRMED/);
  const rejected = f.calls.at(-1).body;
  f.calls.length = 0;
  assert.deepEqual(await f.run(),{synced:true,stats:'confirmed'});
  assert.deepEqual(f.calls.map(c => c.route),['lifecycle','sync','session-stats']);
  assert.deepEqual(f.calls[1].body.messages,[]);
  assert.deepEqual(f.calls.at(-1).body,rejected);
});

test('rounds and final replies stay ordered across a v2 compaction and a fresh writer', async t => {
  const f = await fixture(t);
  const second = windowV2.map(m => ({...m,id:m.id+'_2',
    time:Object.fromEntries(Object.entries(m.time).map(([key,value]) => [key,value+2500]))}));
  const events = () => f.calls.filter(c => c.route === 'session-stats').flatMap(c => c.body.events);
  f.records = v2Messages(id,[...windowV2,...second]);
  await f.run();
  const all = events();
  const rounds = all.filter(e => e.kind === 'round');
  assert.equal(rounds.length,2);
  assert.ok(rounds[1].sequence > rounds[0].sequence);
  for (const round of rounds) {
    const members = all.filter(e => e.round_key === round.key);
    const last = members.findLast(e => e.kind === 'message');
    assert.ok(last.sequence > round.sequence);
    assert.ok(members.filter(e => e.kind === 'tool').every(e => e.sequence < last.sequence));
  }
  const {session_id,task_id,external_key} = f.binding;
  f.state.run_id = randomUUID();
  f.state.writer = contextWriter(f.cfg,['opencode',id,f.state.run_id,session_id,task_id,external_key]);
  await write(f.statePath,f.state);
  f.calls.length = 0;
  const compaction = {id:'cmp_2',type:'compaction',status:'completed',
    time:{created:start},summary:'sensitive-summary'};
  f.records = v2Messages(id,[compaction,...second]);
  await f.run();
  assert.deepEqual(events(),all.filter(e => e.round_key === rounds[1].key));
  assert.equal(f.calls.find(c => c.route === 'sync').body.messages.length,2);
});

test('100 web calls with four 300-character sources fit the negotiated Stats payload and retry only details', async t => {
  const f = await fixture(t);
  const sources = Array.from({length:4},(_,i) => {
    const prefix = 'https://docs.example.com/guide/' + i;
    return (prefix + '/page'.repeat(60)).slice(0,300);
  });
  const [text, template] = f.records[1].parts;
  f.records[1].parts = [text,...Array.from({length:100},(_,i) => ({
    ...template,id:'web_' + i,tool:'websearch',
    state:{...template.state,input:{query:'sensitive'},metadata:{results:sources.map(url => ({url:url+'?token=sensitive'}))}},
  }))];
  f.receipt = {stats_detail_version:undefined};
  await f.run();
  const legacy = f.calls.filter(c => c.route === 'session-stats').flatMap(c => c.body.events);
  assert.equal(legacy.filter(e => e.tool === 'web').length,100);
  assert.ok(legacy.every(e => !e.detail));
  assert.equal(legacy.filter(e => e.usage).length,1);
  f.calls.length = 0;
  f.receipt = {};
  await f.run();
  const pages = f.calls.filter(c => c.route === 'session-stats');
  const detailed = pages.flatMap(c => c.body.events);
  const rows = detailed.filter(e => e.tool === 'web');
  assert.equal(new Set(rows.map(e => e.key)).size,100);
  assert.ok(pages.every(c => Buffer.byteLength(JSON.stringify(c.body)) <= 256*1024));
  for (const row of rows) assert.deepEqual(row.detail,{name:'websearch',sources});
  assert.doesNotMatch(JSON.stringify(f.calls),/sensitive/);
  const updated = new Map([...legacy,...detailed].map(e => [e.key,e]));
  assert.equal(updated.size,legacy.length);
  assert.equal([...updated.values()].filter(e => e.usage).length,1);
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls,[]);
});

test('coalesce simultaneous idle events, cancel deleted work, and ignore events after disposal', async () => {
  const active = [];
  const plugin = await ContextShareStats({client:{}},{record:async (_client, _id, job) => active.push(job.active)});
  const idle = () => plugin.event({event:{type:'session.idle',properties:{sessionID:id}}});
  const status = (type, sessionID=id) => plugin.event({event:{type:'session.status',properties:{sessionID,status:{type}}}});
  await status('busy');
  await status('idle', 'not-a-native-id');
  assert.equal(active.length,0);
  await Promise.all([idle(),idle(),idle()]);
  assert.equal(active.length,2);
  const pending = idle();
  assert.equal(active.at(-1)(),true);
  plugin.event({event:{type:'session.deleted',properties:{info:{id}}}});
  assert.equal(active.at(-1)(),false);
  await pending;
  await status('idle');
  assert.equal(active.length,4);
  await plugin.event({event:{type:'server.instance.disposed'}});
  await status('idle');
  assert.equal(active.length,4);
  plugin.dispose();
  await idle();
  assert.equal(active.length,4);
});
