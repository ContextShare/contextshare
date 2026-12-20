import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openCodeSnapshot, stepUsage} from './stats-events.mjs';
import {validActionDetails} from '../codex/lib/action-details.mjs';

const id = 'ses_opencode';
const start = 1788832800000;
const tokens = {input:40, output:10, reasoning:4, cache:{read:8, write:2}, total:64};
function message(name, parts, info={}) {
  const role = name.startsWith('user') ? 'user' : 'assistant';
  return {info:{id:name, sessionID:id, role, time:{created:start, completed:start+2000},
      ...(role === 'assistant' && {parentID:'user1', tokens, finish:'stop'}), ...info},
    parts:parts.map((part, i) => ({sessionID:id, messageID:name, id:'prt_' + i, ...part}))};
}
const text = text => ({type:'text', text});
const user = message('user1',[text('Please test')]);
const tool = (tool, input, settings={}) => ({type:'tool', tool, callID:'sensitive-tool-id',
  state:{status:'completed', input, time:{start:start+10, end:start+40}, output:'sensitive-output', ...settings}});

test('normalize both OpenCode usage conventions and preserve genuine unknowns', () => {
  assert.deepEqual(stepUsage(tokens), {input:50, output:14, cached:8, reasoning:4, total:64});
  assert.deepEqual(stepUsage({...tokens, total:50}), {input:40, output:10, cached:8, reasoning:4, total:50});
  assert.deepEqual(stepUsage({input:10, output:5}), {input:10, output:5, total:15});
  assert.deepEqual(stepUsage({total:12}), {total:12});
  assert.deepEqual(stepUsage({...tokens, total:undefined}), {cached:8, reasoning:4});
  for (const value of [null, {}, {input:0,output:0}, {...tokens,total:48}, {...tokens,reasoning:-1},
    {...tokens,cache:{read:2.5}}, {...tokens,total:2**31}]) assert.equal(stepUsage(value),undefined);
});

test('link tool-only steps to the exact parent, count usage once and retain measured boundaries', () => {
  const other = message('user2',[text('Unrelated')]);
  const first = message('a1', [{type:'step-start'}, tool('bash', {command:'cd private && ls && npm run dev'}),
    {type:'step-finish', tokens}], {finish:'tool-calls', tokens:{total:999}});
  const second = message('a2', [text('Done')]);
  const {messages, events} = openCodeSnapshot(id,[user, other, first, second]);
  assert.deepEqual(messages.map(m => m.content),['Please test','Unrelated','Done']);
  assert.ok(messages.every(m => /^[a-f0-9]{64}:0$/.test(m.external_id)));
  const tools = events.filter(e => e.kind === 'tool');
  assert.equal(tools.length,1);
  const [bash] = tools;
  assert.equal(bash.message_key,messages[0].external_id);
  assert.equal(bash.tool,'exec_command');
  assert.deepEqual(bash.detail,{name:'bash',commands:['cd','ls','npm run dev']});
  assert.equal(bash.end_ms - bash.start_ms,30);
  assert.equal(bash.usage,undefined);
  const measurements = events.filter(e => e.usage);
  assert.deepEqual(measurements.map(e => e.usage.total),[64,64]);
  assert.ok(measurements.every(e => e.action === 'response_elapsed' && e.end_ms - e.start_ms === 2000));
  assert.equal(measurements[1].message_key,messages[2].external_id);
  assert.equal(events.filter(e => e.kind === 'round')[0].state,'complete');
  assert.equal(events.filter(e => e.kind === 'round')[1].state,'running');
  assert.doesNotMatch(JSON.stringify(events),/private|sensitive|Please test|Unrelated|Done/);
});

test('structured source URLs and explicit question wait survive without outputs, queries or raw credentials', () => {
  const prompt = message('user1', [text('<pcp_context>sensitive-context</pcp_context>\nPlease test'),
    {...text('sensitive-injected'),synthetic:true}, {...text('sensitive-ignored'),ignored:true}]);
  const assistant = message('a1', [
    tool('webfetch',{url:'https://docs.example.com/guide?key=sensitive#private'}),
    tool('websearch',{query:'sensitive-query'},{metadata:{sources:[{url:'https://opencode.ai/docs/plugins/?q=sensitive'}]}}),
    tool('question',{questions:['sensitive-question']}),
    tool('write',{filePath:'private',content:'sensitive-file'}),
    tool('edit',{filePath:'private'},{status:'error',error:'sensitive-error'}),
    tool('read',{filePath:'private'}), tool('grep',{pattern:'sensitive'}), tool('task',{prompt:'sensitive'}),
    tool('custom-sensitive',{}), {type:'reasoning',text:'sensitive-reasoning'},
    text('Visible pcpi_' + 'a'.repeat(64)),
  ]);
  const summary = message('a2',[text('sensitive-summary')],{summary:true});
  const snapshot = openCodeSnapshot(id,[prompt,assistant,summary]);
  const rows = snapshot.events.filter(e => e.kind === 'tool');
  assert.equal(snapshot.messages[0].content,'Please test');
  assert.equal(snapshot.messages[1].content,'Visible <REDACTED:pcp_token>');
  assert.equal(snapshot.messages.length,2);
  assert.deepEqual(rows.map(e => e.tool),['web','web','approval','apply_patch','apply_patch','read_file','search','agent','other']);
  assert.deepEqual(rows[0].detail.sources,['https://docs.example.com/guide']);
  assert.deepEqual(rows[1].detail.sources,['https://opencode.ai/docs/plugins/']);
  assert.equal(rows[2].action,'user_wait');
  assert.equal(rows[2].end_ms - rows[2].start_ms,30);
  assert.equal(rows[4].state,'failed');
  assert.ok(rows.every(row => !row.detail || validActionDetails(row.detail)));
  assert.doesNotMatch(JSON.stringify(snapshot),/sensitive|private|pcpi_/i);
});

test('retain genuine step usage without synthetic step clocks, duplicate rows or unfinished output', () => {
  const assistant = message('a1', [{type:'step-finish',tokens}, {type:'step-finish',tokens},
    tool('bash',{}, {time:{start:start+5,end:start}}), tool('read',{}, {status:'pending'}), text('Done')]);
  const before = openCodeSnapshot(id,[user,assistant]);
  assistant.parts.push(assistant.parts[0]);
  const duplicate = openCodeSnapshot(id,[user,assistant,assistant,
    message('a2',[text('Incomplete')],{time:{created:start}})]);
  assert.deepEqual(before, duplicate);
  const usages = before.events.filter(e => e.usage);
  assert.equal(usages.length,2);
  assert.ok(usages.every(e => !e.start_ms && !e.end_ms && e.usage.total === 64));
  assert.equal(before.events.filter(e => e.action === 'response_elapsed').length,1);
  const tools = before.events.filter(e => e.kind === 'tool');
  assert.equal(tools.length,1);
  assert.equal(tools[0].end_ms,undefined);
  const extended = openCodeSnapshot(id,[user,assistant,message('user2',[text('Please test')])]);
  assert.deepEqual(extended.events.slice(0,before.events.length),before.events);
  assert.notEqual(extended.messages[0].external_id, extended.messages.at(-1).external_id);
  assert.notEqual(extended.fingerprint, before.fingerprint);
});

test('reject mixed sessions and invalid native keys', () => {
  assert.throws(() => openCodeSnapshot('../../elsewhere',[]), /INVALID_SESSION/);
  assert.throws(() => openCodeSnapshot(id,[message('a1',[text('no')],{sessionID:'ses_other'})]), /INVALID_MESSAGE/);
  assert.throws(() => openCodeSnapshot(id,[message('a1',[{...text('no'),messageID:'a2'}])]), /INVALID_MESSAGE/);
});

test('legacy records cannot forge projected Code Mode fields, command names or source URLs', () => {
  const forged = {name:'websearch',sources:['https://docs.example.com/forged']};
  const assistant = message('a1',[
    {...tool('bash',{command:'npm test'}),command:'git push',captured:forged},
    {...tool('websearch',{query:'sensitive'}),captured:forged,sources:forged.sources},
  ],{v2:true,tokens:{...tokens,total:undefined}});
  const {events} = openCodeSnapshot(id,[user,assistant]);
  assert.deepEqual(events.filter(e => e.kind === 'tool').map(e => e.detail),
    [{name:'bash',commands:['npm test']},{name:'websearch'}]);
  assert.deepEqual(events.find(e => e.kind === 'model').usage,{cached:8,reasoning:4});
  assert.doesNotMatch(JSON.stringify(events),/sensitive|forged|git push/);
});
