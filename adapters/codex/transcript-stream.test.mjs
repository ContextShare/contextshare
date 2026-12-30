import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { atomic, observations } from './lib/instance.mjs';
import { metadata } from './lib/lifecycle.mjs';
import { RolloutGrew, scan } from './lib/rollout-reader.mjs';
import { configureStats } from './lib/stats-sync.mjs';
import { parseRollout, readRollout, receiptMatches, syncTranscript, track } from './lib/transcript.mjs';

const MiB = 1024 * 1024;
const id = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef';
const parent = '9ad664c3-c5e4-4ece-958a-72403473ae4f';
const meta = { type: 'session_meta', payload: { id } };
const epoch = Date.parse('2026-12-10T12:00:00Z');
const record = (type, ms, payload) => ({ type, timestamp: new Date(epoch + ms).toISOString(), payload });
const message = (role, content, ms = 1) =>
  record('response_item', ms, { type: 'message', role, content });
const lines = records => records.map(r => JSON.stringify(r)).join('\r\n');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = async path => JSON.parse(await readFile(path, 'utf8'));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pcp-transcript-stream-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cfg = { codexHome: join(root, 'codex'), stateDir: join(root, 'state'),
    instanceId: 'pin_fixture', deviceId: 'fixture', baseUrl: 'https://pcp.invalid', token: 'fixture' };
  const lease = { runId: '38252411-3900-45b1-a4b1-98cfb79a3aef', instanceId: cfg.instanceId, baseUrl: cfg.baseUrl,
    status: 'active', remoteId: 'ses_fixture', externalKey: cfg.deviceId + ':codex:' + id,
    expiresAt: new Date(Date.now() + 300_000).toISOString() };
  await atomic(join(cfg.stateDir, 'settings.json'), JSON.stringify({
    instance_id: cfg.instanceId, device_id: cfg.deviceId, client_type: 'plugin', revision: 1,
    purpose: 'upload', session_id: null, config: { sync_enabled: true },
  }));
  await mkdir(join(cfg.codexHome, 'sessions'), { recursive: true });
  const file = join(cfg.codexHome, 'sessions', 'rollout-' + id + '.jsonl');
  const hook = { session_id: id, transcript_path: file };
  const receipt = join(cfg.stateDir, 'receipts', id + '.json');
  const calls = [];
  const request = async (url, options) => {
    const route = url.split('/').at(-1);
    const body = JSON.parse(options.body);
    calls.push({ route, body });
    if (route === 'lifecycle') return Response.json({});
    if (route === 'session-stats') return Response.json({ accepted: body.events.length });
    assert.equal(route, 'sync');
    return Response.json({ session_id: lease.remoteId, external_key: lease.externalKey,
      verified: !!body.expected_ids, stats_version: 1, stats_timing_version: 1,
      sync: { state: 'synced', source_fingerprint: body.fingerprint } });
  };
  const sync = () => syncTranscript(cfg, hook, request, lease);
  return { cfg, hook, file, receipt, calls, lease, request, sync };
}

test('mixed prompt parts exclude injected context before deriving IDs, telemetry and task summaries', async t => {
  const { cfg, hook, file, calls, sync } = await fixture(t);
  const input = text => ({ type: 'input_text', text });
  const context = input('  <pcp_context>private-injection</pcp_context>');
  const visible = input('Measure the project');
  const base = [meta,record('event_msg',0,{type:'task_started'})];
  const original = parseRollout(lines([...base,message('user', visible.text)]),id,{stats:true});
  for (const parts of [
    [context,visible], [visible,context], [context,visible,context],
    visible.text+'\n'+context.text, context.text+'\r\n'+visible.text,
    [input('<pcp_context>'),input('private-injection'),input('</pcp_context>'),visible],
    [input('<environment_context>private-room</environment_context>'),visible,
      input('<system-reminder>private-note</system-reminder>'),{type:'input_image',text:'private-photo'}],
  ]) {
    assert.deepEqual(parseRollout(lines([...base,message('user',parts)]),id,{stats:true}),original);
  }
  const inline='Explain the <pcp_context> tag';
  assert.equal(parseRollout(lines([...base,message('user',inline)]),id).messages[0].content,inline);
  const split=message('user',[input('Measure'),context,input('the project')]);
  assert.equal(parseRollout(lines([...base,split]),id).messages[0].content,'Measure\nthe project');
  const secret='pcpi_'+'a'.repeat(64);
  const prompt='Measure the project '+secret;
  const row=message('user',[input(prompt),context]);
  await writeFile(file,lines([...base,row]));
  const summary=async prompt=>(await metadata(cfg,{...hook,prompt})).summary;
  const first='Request: Measure the project <REDACTED:pcp_token>';
  assert.equal(await summary(prompt),first);
  assert.equal(await summary(context.text),first);
  assert.equal(await summary(prompt+'\n'+context.text),first);
  assert.equal(await summary('New work'),first+'\nLatest request: New work');
  await appendFile(file,'\n'+lines([row]));
  assert.equal(await summary(prompt),first+'\nLatest request: Measure the project <REDACTED:pcp_token>');
  const result=await sync();
  assert.equal(result.turns,2);
  assert.ok(!JSON.stringify(calls).includes('private-') && !JSON.stringify(calls).includes(secret));
});

test('removes bare PCP credentials from ordinary transcript messages', () => {
  for (const prefix of ['pcpb_', 'pcpc_', 'pcpi_', 'pcpm_', 'pcps_', 'pcp_cgpt_']) {
    const row = message('user', 'Check _' + prefix + 'a'.repeat(64) + '_');
    const result = parseRollout(lines([meta, row]), id);
    assert.equal(result.messages[0].content, 'Check _<REDACTED:pcp_token>_');
  }
});

test('compaction markers are local, independent of Stats and ignore inherited fork history', () => {
  const child={type:'session_meta',payload:{id, forked_from_id:parent,
    source:{subagent:{thread_spawn:{parent_thread_id:parent}}}}};
  const compacted=record('compacted',8,{message:'private-summary',replacement_history:['private-history']});
  const legacy=record('event_msg',9,{type:'context_compacted'});
  const before=[child,compacted,legacy,record('event_msg',10,{type:'turn_started'}),message('user','Check scope')];
  for(const stats of [false,true]) {
    const read=(...tail)=>parseRollout(lines([...before,...tail]),id,{stats});
    assert.equal(read().compaction,undefined);
    const first=read(compacted);
    assert.equal(first.compaction,'5:'+(epoch+8));
    assert.equal(read(compacted,legacy).compaction,first.compaction);
    assert.notEqual(read(compacted,legacy,compacted).compaction,first.compaction);
    assert.equal(read(legacy).compaction,'5:'+(epoch+9));
    assert.ok(!JSON.stringify(first).includes('private-'));
  }
});

test('large rollouts preserve fork boundaries, UTF-8 identity, raw fingerprint and opted-in Stats', async t => {
  const { cfg, hook, file, receipt, calls, lease, sync } = await fixture(t);
  const secret = 'pcpi_' + 'a'.repeat(64);
  const prompt = 'Measure this run ' + secret;
  const answer = '𠀀 and café';
  const before = lines([
    { type: 'session_meta', payload: { id, forked_from_id: parent,
      source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_nickname: 'Meter' } } } } },
    message('user', 'private-inherited'),
    record('event_msg', 0, { type: 'task_started', turn_id: 'private-turn' }),
    record('turn_context', 1, { model: 'fixture-model' }),
    message('user', [{ type: 'input_text', text: prompt }]),
    record('response_item', 2, { type: 'message', role: 'assistant', content: 'private-analysis', channel: 'analysis' }),
    record('response_item', 3, { type: 'function_call', name: 'collaboration.wait_agent',
      call_id: 'private-call', arguments: 'private-args' }),
  ]) + '\r\n\r\n';
  const output = text => lines([record('response_item', 8, {
    type: 'function_call_output', call_id: 'private-orphan', output: text,
  })]) + '\n';
  const reply = message('assistant', [{ type: 'output_text', text: answer }], 12);
  const after = lines([
    record('response_item', 11, { type: 'function_call_output', call_id: 'private-call', output: 'private-result' }),
    reply, reply,
    record('event_msg', 14, { type: 'token_count', turn_id: 'private-turn',
      info: { last_token_usage: { input_tokens: 6, output_tokens: 3, total_tokens: 9 } } }),
    record('event_msg', 20, { type: 'task_complete', turn_id: 'private-turn', time_to_first_token_ms: 2 }),
  ]);

  // Reuse a single output buffer. Split a four-byte character across the
  // 65 MiB boundary, with a complete final JSON record and no trailing LF.
  const block = Buffer.from(output('private-output' + 'x'.repeat(MiB)));
  const head = Buffer.from(before);
  const tail = Buffer.from(after);
  const padding = Buffer.alloc(65 * MiB - 1 - head.length - 64 * block.length - tail.indexOf(answer), 32);
  const hash = createHash('sha256');
  function* bytes() {
    for (const part of [head, ...Array(64).fill(block), padding, tail]) {
      hash.update(part);
      yield part;
    }
  }
  await writeFile(file, bytes());
  const fingerprint = hash.digest('hex');
  assert.ok((await stat(file)).size > 65 * MiB);
  assert.equal(await track(cfg, hook), await realpath(file));
  assert.deepEqual(await read(join(cfg.stateDir, 'sessions', id + '.json')),
    { session_id: id, transcript_path: await realpath(file) });
  assert.deepEqual(await metadata(cfg, hook), {
    parent, title: 'Subagent: Meter', summary: 'Request: Measure this run <REDACTED:pcp_token>',
  });

  const compact = parseRollout(before + output('private-output').repeat(64) + after, id, { stats: true });
  await configureStats(cfg, 'on');
  const verified = await sync();
  assert.equal(verified.fingerprint, fingerprint);
  assert.equal(verified.turns, 3);
  assert.deepEqual(await read(receipt), verified);
  assert.deepEqual(calls.map(c => c.route), ['lifecycle', 'sync', 'sync', 'session-stats']);
  const [, { body: batch }, { body: proof }, { body: stats }] = calls;
  assert.deepEqual(batch.messages, compact.messages);
  const originalKey = (role, ms, content) => digest(JSON.stringify(['codex', id, role, epoch + ms, content]));
  const assistant = originalKey('assistant', 12, answer);
  assert.deepEqual(proof.expected_ids, [originalKey('user', 1, prompt) + ':0', assistant + ':0', assistant + ':1']);
  assert.deepEqual(batch.messages.map(m => m.content), ['Measure this run <REDACTED:pcp_token>', answer, answer]);
  assert.equal(batch.messages[1].base_model, 'fixture-model');
  assert.equal(proof.expected_hash, digest(JSON.stringify(batch.messages.map(m => [m.external_id, m.role, m.content]))));
  assert.equal(stats.fingerprint, fingerprint);
  assert.deepEqual(stats.events, compact.timedEvents);
  assert.deepEqual(stats.events.map(e => e.sequence), [2, 4, 6, 72, 73, 74, 75]);
  const wait = stats.events.find(e => e.action === 'agent_wait');
  assert.equal(wait.end_ms - wait.start_ms, 8);
  assert.equal(stats.events.find(e => e.kind === 'model' && e.usage).usage.total, 9);
  assert.ok(stats.events.some(e => e.action === 'turn_ttft'));
  assert.ok(!JSON.stringify(calls).includes('private-') && !JSON.stringify(calls).includes(secret));
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId), true);

  // Change one hidden byte in place. The visible projection is identical,
  // but an unchanged size and the same task ID cannot validate a receipt.
  const handle = await open(file, 'r+');
  try {
    await handle.write(Buffer.from('z'), 0, 1, head.length + block.indexOf('xxxx'));
  } finally {
    await handle.close();
  }
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId), false);
});

test('a legacy raw fingerprint needs a fresh remote proof without replaying matching content', async t => {
  const {cfg,hook,file,receipt,calls,lease,sync}=await fixture(t);
  await writeFile(file,lines([meta,message('user','Existing request')]));
  const {projection,...legacy}=await sync();
  assert.equal(projection,2);
  await atomic(receipt,JSON.stringify(legacy));
  calls.length=0;
  assert.equal(await receiptMatches(cfg,hook,lease.remoteId),false);
  assert.equal((await sync()).projection,2);
  assert.deepEqual(calls.map(c=>c.route),['sync']);
  assert.deepEqual(calls[0].body.messages,[]);
  assert.equal(calls[0].body.expected_ids.length,1);
  assert.equal(await receiptMatches(cfg,hook,lease.remoteId),true);
  await sync();
  assert.equal(calls.length,1);
});

test('receipt retry respects consent and identity, then an expired snapshot must replay its messages', async t => {
  const { cfg, hook, file, receipt, calls, lease, request, sync } = await fixture(t);
  const text = lines([meta, record('event_msg', 0, { type: 'task_started' }), message('user', 'First')]);
  await writeFile(file, text);
  const initial = await sync();
  assert.equal(initial.fingerprint, digest(text));
  const batch = calls.find(c => c.body.messages?.length).body;
  assert.deepEqual(calls.map(c => c.route), ['lifecycle', 'sync', 'sync']);
  calls.length = 0;
  await sync();
  await configureStats(cfg, 'on');
  for (const change of [{ instanceId: 'pin_other' }, { baseUrl: 'https://elsewhere.invalid' }]) {
    assert.equal(await receiptMatches({ ...cfg, ...change }, hook, lease.remoteId, { lease, request }), false);
  }
  assert.equal(await receiptMatches(cfg, hook, 'ses_other', { lease, request }), false);
  const expired = { ...lease, expiresAt: new Date(0).toISOString() };
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId, { lease: expired, request }), true);
  assert.equal(calls.length, 0);
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId, { lease, request }), true);
  assert.deepEqual(calls.map(c => c.route), ['sync', 'session-stats']);
  assert.deepEqual(calls[0].body.messages, []);
  assert.deepEqual(calls[1].body.events, parseRollout(text, id, { stats: true }).events);
  const current = await read(receipt);
  await atomic(receipt, JSON.stringify({ ...current, verified_at: 0 }));
  calls.length = 0;
  const fresh = await sync();
  assert.ok(fresh.verified_at > 0);
  assert.deepEqual(calls.map(c => c.route), ['lifecycle', 'sync', 'sync']);
  assert.deepEqual(calls[1].body, batch);
});

test('a changed source during verification is queued again without confirming or publishing Stats', async t => {
  const { cfg, hook, file, receipt, calls, lease, request } = await fixture(t);
  await configureStats(cfg, 'on');
  await writeFile(file, lines([meta, message('user', 'Before')]));
  const race = async (url, options) => {
    const response = await request(url, options);
    if (calls.at(-1).body.expected_ids) await writeFile(file, lines([meta, message('user', 'During')]));
    return response;
  };
  assert.equal(await syncTranscript(cfg, hook, race, lease), undefined);
  assert.deepEqual(calls.map(c => c.route), ['lifecycle', 'sync', 'sync', 'sync']);
  assert.deepEqual(calls.at(-1).body.messages, []);
  assert.equal(calls.at(-1).body.expected_ids, undefined);
  assert.equal((await observations(cfg)).sync_pending, 1);
  await assert.rejects(read(receipt), { code: 'ENOENT' });
});

test('a hook deadline stops initial, prefix and replay scans at the current record', async t => {
  const { cfg, hook, file, calls } = await fixture(t);
  await writeFile(file, lines([meta]));
  const path = await realpath(file);
  const prefix = { ...await scan(path), file: path };
  await appendFile(file, '\n' + lines([message('user', 'Next'), message('assistant', 'Last')]));
  const verify = { ...await scan(path), file: path };
  for (const options of [{}, { prefix }, { verify }]) {
    const clock = new AbortController();
    const reason = new DOMException('Hook deadline', 'TimeoutError');
    const seen = [];
    await assert.rejects(scan(path, (_, index) => {
      seen.push(index);
      clock.abort(reason);
    }, options.verify?.bytes, { ...options, signal: clock.signal }), error => error === reason);
    assert.deepEqual(seen, [0]);
    await assert.rejects(readRollout({ ...cfg, hookDeadline: clock.signal }, hook, { prefix }), error => error === reason);
  }
  assert.equal((await readRollout(cfg, hook, { prefix })).fingerprint, verify.fingerprint);
  assert.equal(calls.length, 0);
});

test('a deadline after remote verification preserves the last receipt until the watcher completes', async t => {
  const { cfg, hook, file, receipt, calls, lease, request, sync } = await fixture(t);
  await configureStats(cfg, 'on');
  await writeFile(file, lines([meta, message('user', 'First')]));
  const before = await sync();
  await appendFile(file, '\n' + lines([message('assistant', 'Next')]));
  const clock = new AbortController();
  cfg.hookDeadline = clock.signal;
  const reason = new DOMException('Hook deadline', 'TimeoutError');
  calls.length = 0;
  const expire = async (url, options) => {
    const reply = await request(url, options);
    if (calls.at(-1).body.expected_ids) clock.abort(reason);
    return reply;
  };
  await assert.rejects(syncTranscript(cfg, hook, expire, lease, undefined, { lifecycle: true }), error => error === reason);
  assert.deepEqual(calls.map(c => c.route), ['lifecycle', 'sync', 'sync']);
  assert.deepEqual(await read(receipt), before);
  await assert.rejects(receiptMatches(cfg, hook, lease.remoteId), error => error === reason);
  delete cfg.hookDeadline;
  assert.equal((await sync()).turns, 2);
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId), true);
});

test('Stats preserves a newer receipt even when the local run is unchanged', async t => {
  const { cfg, hook, file, receipt, lease, request, calls } = await fixture(t);
  await configureStats(cfg, 'on');
  await writeFile(file, lines([meta, message('user', 'First')]));
  let newer;
  const race = async (url, options) => {
    const reply = await request(url, options);
    if (url.endsWith('/session-stats')) {
      const current = await read(receipt);
      newer = { ...current, verified_at: current.verified_at + 1 };
      await atomic(receipt, JSON.stringify(newer));
      return Response.json({ code: 'STATS_UNVERIFIED' }, { status: 409 });
    }
    return reply;
  };
  const result = await syncTranscript(cfg, hook, race, lease);
  assert.equal(calls.at(-1).route, 'session-stats');
  assert.equal(result.turns, 1);
  assert.deepEqual(await read(receipt), newer);
});

test('growth during a scan can only retry the original bytes in the same file',async t=>{
  const {cfg,hook,file,calls,receipt}=await fixture(t);
  const full=lines([meta,message('user','Café 𠀀'),message('assistant','Final bytes')]);
  const partial=full.slice(0,-4);
  await writeFile(file,partial);
  let changed;
  // The header arrives before the incomplete last line. Append after the
  // fixed extent is captured without relying on filesystem or timer speed.
  await assert.rejects(scan(await realpath(file),(_,i)=>{
    if(i===0)appendFileSync(file,full.slice(-4));
  }),error=>{
    changed=error;
    return error instanceof RolloutGrew;
  });
  assert.equal(changed.prefix.fingerprint,digest(partial));
  assert.equal(changed.prefix.bytes,Buffer.byteLength(partial));
  assert.ok(!JSON.stringify(changed).includes(file));
  const next=await readRollout(cfg,hook,{prefix:changed.prefix});
  assert.equal(next.fingerprint,digest(full));
  assert.equal(next.messages.length,2);
  await assert.rejects(readRollout(cfg,hook,{prefix:{...changed.prefix,identity:'different'}}),/TRANSCRIPT_IDENTITY_MISMATCH/);
  await writeFile(file,full.replace('Café','café'));
  await assert.rejects(readRollout(cfg,hook,{prefix:changed.prefix}),/TRANSCRIPT_PREFIX_MISMATCH/);
  assert.equal(calls.length,0);
  await assert.rejects(read(receipt),{code:'ENOENT'});
});

test('a growing active rollout retries just the proved prefix and still verifies all rows', async t => {
  const { cfg, hook, file, receipt, calls, lease, request, sync } = await fixture(t);
  const rows = [meta, ...Array.from({length: 41}, (_, n) => message('user', 'Step ' + n, n))];
  await writeFile(file, lines(rows));
  const race = async (url, options) => {
    const reply = await request(url, options);
    if (calls.at(-1).body.expected_ids) await appendFile(file, '\n' + lines([message('assistant', 'Next')]));
    return reply;
  };
  assert.equal(await syncTranscript(cfg, hook, race, lease), undefined);
  await assert.rejects(read(receipt), {code: 'ENOENT'});
  const sizes = () => calls.filter(c => c.route === 'sync').map(c => c.body.messages.length);
  assert.deepEqual(sizes(), [20, 20, 1, 0, 0]);
  calls.length = 0;
  assert.equal((await sync()).turns, 42);
  assert.deepEqual(sizes(), [1, 0]);
  assert.equal(calls.at(-1).body.expected_ids.length, 42);
  calls.length = 0;
  await appendFile(file, '\n' + lines([{type: 'event_msg', payload: {type: 'task_complete'}}]));
  assert.equal((await sync()).turns, 42);
  assert.deepEqual(sizes(), [0]);
  calls.length = 0;
  await syncTranscript(cfg, hook, request, {...lease, status: 'closing', force: true});
  assert.deepEqual(sizes(), [20, 20, 2, 0]);
});

test('a changed prefix or writer requires full replay and a missing remote row gets one repair', async t => {
  const { cfg, hook, file, calls, lease, request, sync } = await fixture(t);
  const rows = [meta, ...Array(20).fill(message('user', 'Old'))];
  await writeFile(file, lines(rows));
  await sync();
  const sizes = () => calls.filter(c => c.route === 'sync').map(c => c.body.messages.length);
  rows[1] = message('user', 'New');
  await writeFile(file, lines(rows));
  calls.length = 0;
  await sync();
  assert.deepEqual(sizes(), [20, 0]);
  await appendFile(file, '\n' + lines([message('user', 'Another')]));
  calls.length = 0;
  let missing = true;
  const recover = async (url, options) => {
    const reply = await request(url, options);
    if (missing && calls.at(-1).body.expected_ids) {
      missing = false;
      return Response.json({code: 'REMOTE_TRANSCRIPT_MISMATCH'}, {status: 409});
    }
    return reply;
  };
  await syncTranscript(cfg, hook, recover, lease);
  assert.deepEqual(sizes(), [1, 0, 20, 1, 0]);
  calls.length = 0;
  await appendFile(file, '\n' + lines([message('assistant', 'End')]));
  await syncTranscript(cfg, hook, request, {...lease, runId: id});
  assert.deepEqual(sizes(), [20, 2, 0]);
});

test('a proof for a different remote session cannot unlock presence or optional Stats', async t => {
  const { cfg, hook, file, calls, lease, request, receipt } = await fixture(t);
  await configureStats(cfg, 'on');
  await writeFile(file, lines([meta, message('user', 'My thread')]));
  const wrong = async (url, options) => {
    const reply = await request(url, options);
    return Response.json({ ...await reply.json(), session_id: 'ses_unrelated' });
  };
  await assert.rejects(syncTranscript(cfg, hook, wrong, lease), /REMOTE_TRANSCRIPT_MISMATCH/);
  await assert.rejects(read(receipt), { code: 'ENOENT' });
  assert.ok(calls.every(c => c.route !== 'session-stats'));
});

test('legacy records before the header respect fork privacy and retain their ordinals', async t => {
  const { file, sync, calls } = await fixture(t);
  const rows = [message('user', 'inherited'), { type: 'session_meta', payload: {
    id, forked_from_id: parent, source: {subagent: {thread_spawn: {parent_thread_id: parent}}},
  }}, record('event_msg', 2, {type:'turn_started'}), message('user', 'permitted')];
  await writeFile(file, lines(rows));
  assert.equal((await sync()).turns, 1);
  assert.deepEqual(calls[1].body.messages.map(m => m.content), ['permitted']);
  assert.equal(parseRollout(lines(rows), id, {stats:true}).events.at(-1).sequence, 3);
});

test('partial and invalid lines cannot publish earlier batches or replace a verified receipt', async t => {
  const { cfg, hook, file, receipt, calls, lease, sync } = await fixture(t);
  const prefix = lines([meta, ...Array(21).fill(message('user', 'Repeat'))]) + '\n';
  const end = JSON.stringify(message('assistant', 'Finished'));
  const invalid = error => error instanceof SyntaxError || error.message === 'TRANSCRIPT_INVALID_JSON';
  await writeFile(file, prefix + end.slice(0, -1));
  await assert.rejects(sync(), invalid);
  await assert.rejects(metadata(cfg, hook), invalid);
  assert.equal(calls.length, 0);
  assert.equal((await observations(cfg)).sync_pending, 1);
  await assert.rejects(read(receipt), { code: 'ENOENT' });

  // Complete the same record in place, still without a final newline.
  await appendFile(file, end.slice(-1));
  const confirmed = await sync();
  assert.equal(confirmed.fingerprint, digest(prefix + end));
  assert.equal(confirmed.turns, 22);
  assert.deepEqual(calls.filter(c => c.route === 'sync').map(c => c.body.messages.length), [20, 2, 0]);
  assert.equal((await observations(cfg)).sync_pending, 0);
  calls.length = 0;
  await appendFile(file, '\n{bad json}\n' + end);
  assert.equal(await receiptMatches(cfg, hook, lease.remoteId), false);
  await assert.rejects(sync(), invalid);
  // A replacement character would turn this byte sequence into valid JSON.
  // Never acknowledge altered text or repeat the record in diagnostics.
  await writeFile(file, [Buffer.from(prefix + '{"type":"private-fragment'),
    Buffer.from([0xff]), Buffer.from('"}\n')]);
  await assert.rejects(sync(), { message: 'TRANSCRIPT_INVALID_JSON' });
  assert.ok(!JSON.stringify(await observations(cfg)).includes('private-fragment'));
  await writeFile(file, lines([{ type: 'session_meta', payload: { id: parent } }, message('user', 'Mismatch')]));
  await assert.rejects(sync(), /TRANSCRIPT_IDENTITY_MISMATCH/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await read(receipt), confirmed);
  assert.equal((await observations(cfg)).sync_pending, 1);
});

test('record, visible count and retained UTF-8 limits fail before any upload', async t => {
  const { cfg, file, receipt, calls, sync } = await fixture(t);
  const head = Buffer.from(lines([meta]) + '\n');
  const chunk = Buffer.alloc(MiB, 120);
  const prefix = Buffer.from(lines([message('user', 'Visible')]) +
    '\n{"type":"response_item","payload":{"type":"function_call_output","output":"');
  await writeFile(file, [head, prefix, ...Array(16).fill(chunk), Buffer.from('"}}\n')]);
  await assert.rejects(sync(), /TRANSCRIPT_RECORD_TOO_LARGE/);

  const line = JSON.stringify(message('assistant', 'Small')) + '\n';
  await writeFile(file, [head, ...Array(40).fill(Buffer.from(line.repeat(500))), Buffer.from(line)]);
  await assert.rejects(sync(), /TRANSCRIPT_TOO_LARGE/);

  // 683 × 96 KiB exceeds 64 MiB of UTF-8 while staying well below
  // both the per-message character limit and 64 MiB of UTF-16 code units.
  const wide = Buffer.from(JSON.stringify(message('assistant', '界'.repeat(32768))) + '\n');
  await writeFile(file, [head, ...Array(683).fill(wide)]);
  await assert.rejects(sync(), /TRANSCRIPT_TOO_LARGE/);
  assert.equal(calls.length, 0);
  assert.equal((await observations(cfg)).sync_pending, 1);
  await assert.rejects(read(receipt), { code: 'ENOENT' });
});
