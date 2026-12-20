import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRollout } from './lib/transcript.mjs';
import { sessionEventCollector, timedEvents } from './lib/session-stats.mjs';

const id = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef', turn = 'private-turn';
const start = Date.parse('2026-12-18T00:00:00Z');
const record = (type, at, payload) => ({type, timestamp:new Date(start+at).toISOString(), payload});
const marker = (type, at, data) => record('event_msg',at,{type,turn_id:turn,...data});
const item = (type, key, from, to, data, fields) => marker('item_completed',to,{
  thread_id:id, started_at_ms:start+from, completed_at_ms:start+to,
  item:{type,id:key,...data}, ...fields,
});
const api = (type, at, data) => record('response_item',at,{type,...data});
const usage = {input_tokens:8,output_tokens:2,reasoning_output_tokens:1,cached_input_tokens:6,total_tokens:10};
const cost = {input:8,output:2,reasoning:1,cached:6,total:10};
const counters = n => Object.fromEntries(Object.entries(usage).map(([key,c])=>[key,c*n]));
const response = (at, n=1, more) => record('token_usage_record',at,{
  thread_id:id, turn_id:turn, response_id:'private-response-'+n, usage,
  thread_token_usage:counters(n), ...more,
});
const count = (at, n=1, data) => marker('token_count',at,{
  info:{last_token_usage:usage,total_token_usage:counters(n)},...data,
});
const begin = [record('session_meta',0,{id}),marker('task_started',1),
  api('message',2,{role:'user',content:'private-prompt'})];
const parse = rows => parseRollout([...begin,...rows].map(v=>JSON.stringify(v)).join('\n'),id,{stats:true});
const rowsOf = rows => {
  const result = parse(rows);
  return result.detailedEvents ?? result.timedEvents ?? result.events;
};
const usageOf = rows => rowsOf(rows).filter(e=>e.usage);
const call = api('custom_tool_call',15,{call_id:'private-c',name:'exec',input:'await tools.exec_command({cmd:"ls private-file"})'});
const result = api('custom_tool_call_output',32,{call_id:'private-c',output:'private-output'});
const live = [item('Reasoning','r1',5,13,{summary_text:'private-summary'}),call,response(16),
  item('CommandExecution','cn',17,31,{command:['bash','-lc','cd private-dir && ls'],status:'failed',exit_code:1}),result,count(33)];

test('pairs modern reports, delayed snapshots and duplicate totals without changing old keys or charging tools',()=>{
  const rows = [...live,count(34),item('Reasoning','r2',41,47),response(50,2),count(72,2),marker('task_complete',80)];
  const {events,detailedEvents:full} = parse(rows);
  assert.deepEqual(full.slice(0,events.length).map(e=>[e.key,e.sequence,e.message_key]),
    events.map(e=>[e.key,e.sequence,e.message_key]));
  assert.deepEqual(full.filter(e=>e.usage).map(e=>[e.action,e.start_ms-start,e.end_ms-start,e.usage]),
    [['response_elapsed',5,16,cost],['response_elapsed',41,50,cost]]);
  assert.deepEqual(full.filter(e=>e.tool).map(e=>[e.detail,e.state,e.usage]),[
    [{name:'functions.exec'},'complete',undefined],
    [{name:'exec_command',commands:['cd','ls']},'failed',undefined],
  ]);
  assert.equal(full.filter(e=>e.action==='model_wait').length,0);
  assert.equal(new Set(full.map(e=>e.key)).size,full.length);
  assert.doesNotMatch(JSON.stringify(full),/private-/);
  assert.ok(events.every(e=>!e.detail && !e.action));
  assert.deepEqual(full,rowsOf(rows));
});

test('leaves a pending response unmatched until a snapshot or a closed native-only turn',()=>{
  const prefix = live.slice(0,3);
  assert.equal(usageOf(prefix).length,0);
  assert.equal(usageOf(live).length,1);
  const native = usageOf([...prefix,response(16),marker('task_complete',40)]);
  assert.deepEqual(native.map(e=>e.usage),[cost]);
  assert.equal(native[0].start_ms,start+5);
  assert.equal(native[0].end_ms,start+16);
  const direct = api('message',3,{role:'assistant',content:'private',response_id:'private-response-1',usage});
  assert.deepEqual(usageOf([direct,response(5),count(6,1,{response_id:'private-response-1'}),
    marker('task_complete',7)]).map(e=>e.kind),['message']);
});

test('correlates a reply by ID and records only explicit first-token measurements',()=>{
  const report = response(40,1,{request_started_at_ms:start+4,first_token_at_ms:start+10});
  const snapshot = count(50,1,{response_id:'private-response-1'});
  const full=rowsOf([report,snapshot]);
  assert.deepEqual(full.filter(e=>e.action).map(e=>[e.action,e.start_ms-start,e.end_ms-start,e.usage]),
    [['response_elapsed',4,40,cost],['model_wait',4,10,undefined]]);
  for(const first of [0,3,41,-2]) {
    const set=rowsOf([response(40,1,{request_started_at_ms:start+4,first_token_at_ms:start+first}),snapshot]);
    assert.ok(!set.some(e=>e.action==='model_wait'));
  }
});

test('measures a returned result to next response without counting it as provider latency',()=>{
  const next = item('Reasoning','r2',48,60);
  const events=rowsOf([...live,api('message',36,{role:'developer',content:'private'}),next,response(61,2),count(70,2)]);
  const gap=events.find(e=>e.action==='tool_to_response');
  assert.deepEqual([gap.start_ms-start,gap.end_ms-start,gap.usage],[32,48,undefined]);
  assert.equal(events.some(e=>e.action==='model_wait'),false);
  for(const interruption of [
    api('message',37,{role:'user',content:'private'}),marker('turn_aborted',37),
    marker('context_compacted',37),item('CommandExecution','background',17,37,{command:['ls']}),
    marker('stream_error',37),record('compacted',37,{message:'private'}),
    record('inter_agent_communication_metadata',37,{}),
  ]) assert.ok(!rowsOf([...live,interruption,next]).some(e=>e.action==='tool_to_response'));
  assert.ok(!rowsOf([result,count(33),next]).some(e=>e.action==='tool_to_response'));
});

test('matches native web, MCP, file and compaction evidence without repeating prior actions',()=>{
  const action={type:'open_page',url:'https://example.org/docs?token=private-query#private'};
  const rows=[item('WebSearch','web1',4,10,{action}),api('web_search_call',11,{id:'web1',action}),
    api('function_call',12,{namespace:'mcp__cua_repl',name:'js',call_id:'m1',arguments:'private-code'}),
    item('McpToolCall','m1',13,20,{server:'cua_repl',tool:'js',result:'private-result'}),
    api('function_call_output',21,{call_id:'m1'}),
    item('FileChange','patch',24,26,{changes:['private-file']}),
    record('compacted',40,{message:'private-history'}),item('ContextCompaction','cm',28,41),
    marker('task_complete',50)];
  const {timedEvents:old,detailedEvents:full}=parse(rows);
  assert.deepEqual(full.filter(e=>e.tool).map(e=>[e.tool,e.detail,e.start_ms-start]),[
    ['web',{name:'web.open_page',sources:['https://example.org/docs']},4],
    ['browser',{name:'mcp__cua_repl.js'},12],
    ['apply_patch',{name:'apply_patch'},24],
  ]);
  assert.equal(full.filter(e=>e.action==='compaction').length,1);
  const compact=full.find(e=>e.action==='compaction');
  assert.equal(compact.key,old.at(-1).key);
  assert.equal(compact.start_ms,start+28);
  assert.doesNotMatch(JSON.stringify(full),/private/);
});

test('native actions can outlive their wrapper and retain only safe display labels',()=>{
  const rows=[...live,item('CommandExecution','bg',22,80,{command:['npm','run','dev']}),
    item('CommandExecution','bg',22,80,{command:['npm','run','dev']}),
    api('function_call',81,{name:'wait',call_id:'wait1'}),
    api('function_call_output',90,{call_id:'wait1'}),
    api('function_call',91,{name:'write_stdin',arguments:'{"chars":""}',call_id:'poll'}),
    api('function_call_output',92,{call_id:'poll'}),
    api('function_call',93,{name:'write_stdin',arguments:'{"chars":"private-text"}',call_id:'send'}),
    api('function_call_output',95,{call_id:'send'})];
  const events=rowsOf(rows);
  const commands=events.filter(e=>e.tool==='exec_command');
  assert.equal(commands.length,2);
  assert.deepEqual(commands.at(-1).detail.commands,['npm run dev']);
  assert.equal(commands.at(-1).end_ms,start+80);
  assert.deepEqual(events.filter(e=>e.tool==='write_stdin').map(e=>e.action),['command_poll','command_poll',undefined]);
  assert.doesNotMatch(JSON.stringify(events),/private/);
});

test('never reads private reasoning text or retained output, never crosses turn or thread',()=>{
  const reason=item('Reasoning','r',3,4);
  const command=item('CommandExecution','cmd',5,8,{command:['python','-m','pytest']});
  for(const [obj,field] of [[reason,'raw_content'],[reason,'summary_text'],[command,'aggregated_output']]) {
    Object.defineProperty(obj.payload.item,field,{get(){assert.fail('unexpected private content read')}});
  }
  const timing={actions:new Map(),extra:[]},collector=sessionEventCollector(id,timing,true);
  const rows=[...begin,reason,command,response(13),count(17),
    item('FileChange','p',30,36,{}, {thread_id:'foreign'}),
    item('CommandExecution','x',30,36,{command:['npm']},{turn_id:'other'}),
    response(40,2,{turn_id:'other'}),response(41,2,{thread_id:'foreign'}),
    item('WebSearch','bad',47,43,{action:{type:'search'}}),
    marker('task_complete',50)];
  rows.forEach((row,n)=>collector.add(row,n,n===2?'key':undefined));
  const full=collector.detailed(timedEvents(collector.finish(),timing));
  assert.deepEqual(full.filter(e=>e.tool).map(e=>e.detail),[{name:'exec_command',commands:['python -m pytest']}]);
  assert.deepEqual(full.filter(e=>e.usage).map(e=>e.usage),[cost]);
});

test('conflicting reports, late duplicate IDs and partial legacy snapshots cannot double charge',()=>{
  const done=marker('task_complete',90);
  const native=response(20);
  const legacy=count(30,1,{info:{last_token_usage:usage}});
  for(const rows of [[native,legacy],[response(20,1,{thread_token_usage:null}),count(30)],
    [count(10),native],[native,response(22,1,{response_id:'new-id'}),count(30)],
    [native,count(30,1,{info:{total_token_usage:usage,last_token_usage:{total_tokens:7}}})]]) {
    const measured=usageOf([...rows,done]);
    assert.equal(measured.length,1);
    assert.equal(measured[0].action,undefined);
  }
});
