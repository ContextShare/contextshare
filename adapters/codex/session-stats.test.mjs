import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from './bin/pcp-instance.mjs';
import { configureStats } from './lib/stats-sync.mjs';
import { maxStatsEvents, sessionEventCollector, sessionEvents, timedEvents } from './lib/session-stats.mjs';
import { parseRollout, parseTranscript, syncTranscript } from './lib/transcript.mjs';
import { lifecycleFile, runLifecycle } from './lib/lifecycle.mjs';
import { atomic, observations } from './lib/instance.mjs';

const id = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef';
const run = '38252411-3900-45b1-a4b1-98cfb79a3aef';
const epoch = Date.parse('2026-12-10T12:00:00Z');
const meta = { type: 'session_meta', payload: { id } };
const record = (type, offset, payload) => ({
  type, payload, ...(offset != null && { timestamp: new Date(epoch + offset).toISOString() }),
});
const marker = (type, offset, extra) => record('event_msg', offset, { type, turn_id: 'private-turn', ...extra });
const item = (type, offset, extra) => record('response_item', offset, { type, ...extra });
const message = (role, offset, extra) => item('message', offset, { role, content: 'private-' + role, ...extra });
const usage = { input_tokens: 30, cached_input_tokens: 12, output_tokens: 8, reasoning_output_tokens: 3, total_tokens: 38 };
const counters = { input: 30, cached: 12, output: 8, reasoning: 3, total: 38 };
const snapshot = (at, total, last = usage, extra) => marker('token_count', at, {
  info: { last_token_usage: last, total_token_usage: { total_tokens: total } }, ...extra,
});
const text = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const rollout = rows => parseRollout(text(rows), id, { stats: true });
const base = [meta, marker('task_started', 0), message('user', 1)];

test('incremental stats preserve original ordinals, pairing and timing without reading tool outputs', () => {
  const rows = [...base, item('function_call', 2, { name: 'wait_agent', call_id: 'private-id' }),
    item('function_call_output', 3, { call_id: 'private-id' }), marker('turn_completed', 4, { time_to_first_token_ms: 1 })];
  Object.defineProperty(rows[4].payload, 'output', { get: () => assert.fail('unexpected output read') });
  const visible = new Map([[0, 'skipped'], [2, 'visible']]);
  const timing = { actions: new Map(), extra: [] }, collector = sessionEventCollector(id, timing);
  for (let i = 1; i < rows.length; i++) collector.add(rows[i], i, visible.get(i));
  const events = collector.finish();
  assert.deepEqual(events, sessionEvents(id, rows, visible, 1));
  assert.deepEqual(events.map(row => row.sequence), [1, 2, 3]);
  assert.equal(events[2].end_ms, epoch + 3);
  assert.deepEqual(timedEvents(events, timing).map(row => row.action), [undefined, undefined, 'agent_wait', 'turn_ttft']);
  assert.doesNotMatch(JSON.stringify(events), /private-/);
});

test('many response IDs linked to one message cannot grow the attribution set indefinitely', () => {
  const collector = sessionEventCollector(id), info = { last_token_usage: usage };
  collector.add(marker('turn_started', 0), 0);
  collector.add(message('user', 1, { id: 'ref' }), 1, 'visible');
  for (let i = 0; i <= maxStatsEvents; i++) {
    collector.add(marker('token_count', null, { message_id: 'ref', info, response_id: String(i) }), i + 2);
  }
  assert.equal(collector.finish(), undefined);
});

test('message IDs, visibility and transcript payloads are unchanged by optional stats', () => {
  const rows = [...base, message('assistant', 2, { channel: 'analysis' }),
    message('assistant', 3, { recipient: 'private-target' }),
    message('user', 4, { content: '<pcp_context>private-history</pcp_context>' }),
    message('assistant', 5), message('assistant', 5), marker('task_complete', 6)];
  const { messages, events } = rollout(rows);
  assert.deepEqual(messages, parseTranscript(text(rows), id));
  assert.equal(messages.length, 3);
  assert.deepEqual(events.map(row => row.kind), ['round', 'message', 'message', 'message']);
  assert.deepEqual(events.slice(1).map(row => row.message_key), messages.map(row => row.external_id));
  assert.match(messages[2].external_id, /:1$/);
  assert.ok(events.every(row => row.round_key === events[0].key));
  assert.equal(events[0].message_key, messages[0].external_id);
  assert.equal(events[0].start_ms, epoch);
  assert.equal(events[0].end_ms, epoch + 6);
  assert.ok(events.slice(1).every(row => row.start_ms === undefined && row.usage === undefined));
  assert.deepEqual(rollout(rows).events, events);
  assert.equal(parseRollout(text(rows), id).events, undefined);
});

test('skip inherited fork history, unanchored rounds, cross-turn markers and hidden reasoning', () => {
  const parent = { ...meta, payload: { id, source: { subagent: {} }, forked_from_id: 'private-parent' } };
  const rows = [parent, message('user', 0), snapshot(1, 38),
    marker('turn_started', 2), message('assistant', 3, { channel: 'analysis', usage }),
    item('function_call', 4, { name: 'private-command', call_id: 'private-id' }),
    snapshot(5, 76), marker('turn_completed', 6)];
  assert.deepEqual(rollout(rows).events, []);
  rows.push(marker('turn_started', 7), message('user', 8),
    snapshot(9, 114, usage, { turn_id: 'private-different' }),
    marker('turn_completed', 10, { turn_id: 'private-different' }), marker('turn_aborted', 11));
  const { events } = rollout(rows);
  assert.deepEqual(events.map(row => row.kind), ['round', 'message']);
  assert.equal(events[0].state, 'cancelled');
  assert.equal(events[0].end_ms, epoch + 11);
  assert.ok(!JSON.stringify(events).includes('private-'));
});

test('exact provider usage stays on the linked message and model snapshots are counted once', () => {
  const rows = [...base, message('assistant', 2, { id: 'private-1', usage, response_id: 'private-response' }),
    snapshot(3, 38, usage, { response_id: 'private-response' }),
    message('assistant', 4, { id: 'private-2' }), snapshot(5, 76, usage, { item_id: 'private-2' }),
    snapshot(6, 114), snapshot(7, 114), marker('token_count', 8, { info: { total_token_usage: usage } }),
    snapshot(9, 3, { input_tokens: 2, output_tokens: 1, total_tokens: 3 }), marker('turn_completed', 10)];
  const { events, messages } = rollout(rows);
  assert.deepEqual(events.filter(row => row.usage).map(row => row.kind), ['message', 'message', 'model', 'model']);
  assert.equal(events[1].usage, undefined);
  assert.deepEqual(events[2].usage, counters);
  assert.deepEqual(events[3].usage, counters);
  assert.equal(events[4].message_key, messages[2].external_id);
  assert.deepEqual(events[4].usage, counters);
  assert.deepEqual(events[5].usage, { input: 2, output: 1, total: 3 });
  assert.equal(events[5].duration_ms, undefined);
  assert.ok(!JSON.stringify(events).includes('private-'));
});

test('malformed values are omitted and zero measurements stay zero', () => {
  const invalid = [{ input_tokens: -1 }, { ...usage, cached_input_tokens: 31 }, { ...usage, reasoning_output_tokens: 9 },
    { cached_input_tokens: 7, output_tokens: 5, total_tokens: 10 },
    { input_tokens: 7, reasoning_output_tokens: 5, total_tokens: 10 },
    { ...usage, total_tokens: 37 }, { input_tokens: 2 ** 31 }, { output_tokens: 0.5 }, { total_tokens: 'private-text' }];
  const rows = [...base, ...invalid.map((usage, i) => message('assistant', 2 + i, { usage })),
    message('assistant', null, { duration_ms: 0, usage: { total_tokens: 0 } }),
    message('assistant', 10, { start_ms: epoch + 11, duration_ms: -1 }), marker('task_complete', -1)];
  const { events } = rollout(rows);
  assert.deepEqual(events.filter(row => row.usage).map(row => row.usage), [{ total: 0 }]);
  assert.equal(events.at(-2).duration_ms, 0);
  assert.equal(events.at(-2).end_ms, undefined);
  assert.equal(events.at(-1).end_ms, undefined);
  assert.equal(events.at(-1).duration_ms, undefined);
  assert.equal(events[0].end_ms, undefined);
});

test('interleaved tool calls pair by call ID and serialize only allowlisted metadata', () => {
  const rows = [...base,
    item('function_call', 2, { name: 'exec_command', call_id: 'private-a', arguments: 'private-arguments' }),
    item('custom_tool_call', 3, { name: 'private-tool', call_id: 'private-b', input: 'private-input' })];
  const before = rollout(rows).events;
  rows.push(item('custom_tool_call_output', 4, { call_id: 'private-b', output: 'private-output', status: 'failed' }),
    message('assistant', 5), item('function_call_output', 6, { call_id: 'private-a', output: 'private-output' }),
    item('function_call_output', 7, { call_id: 'private-unmatched' }), marker('task_complete', 8));
  const { events } = rollout(rows);
  assert.deepEqual(events.slice(0, 4).map(row => row.key), before.map(row => row.key));
  assert.equal(before[2].state, 'running');
  assert.deepEqual(events.filter(row => row.kind === 'tool').map(row => [row.tool, row.state, row.start_ms, row.end_ms]), [
    ['exec_command', 'complete', epoch + 2, epoch + 6], ['other', 'failed', epoch + 3, epoch + 4],
  ]);
  assert.equal(events[2].message_key, events[1].message_key);
  assert.ok(events.every(row => /^[0-9a-f]{64}$/.test(row.key)));
  assert.ok(!JSON.stringify(events).includes('private-'));
});

test('native operation markers share a call with function results and keep the explicit anchor', () => {
  const call = { call_id: 'private-id', message_id: 'private-question' };
  const rows = [meta, marker('turn_started', 0), message('user', 1, { id: call.message_id }),
    message('assistant', 2), marker('exec_command_begin', 3, { ...call, command: ['private-command'] }),
    item('function_call', 4, { ...call, name: 'exec_command' }),
    marker('exec_command_end', 5, { ...call, exit_code: 1, stderr: 'private-error' }),
    item('function_call_output', 6, { ...call, output: 'private-output' }), marker('turn_completed', 7)];
  const { events } = rollout(rows);
  const tool = events.filter(row => row.kind === 'tool');
  assert.equal(tool.length, 1);
  assert.equal(tool[0].message_key, events[1].message_key);
  assert.equal(tool[0].state, 'failed');
  assert.equal(tool[0].end_ms, epoch + 5);
  assert.ok(!JSON.stringify(events).includes('private-'));
});

test('timing enriches only verified tool identities and preserves all original base event keys', () => {
  const calls = [
    ['wait_agent', null, 'agent_wait'], ['functions.wait_agent', null, 'agent_wait'],
    ['collaboration.wait_agent', null, 'agent_wait'], ['wait_agent', 'multi_agent_v1', 'agent_wait'],
    ['wait_agent', 'collaboration', 'agent_wait'], ['request_user_input', 'message_user', 'user_wait'],
    ['functions.request_user_input', null, 'user_wait'], ['request_user_input', null, 'user_wait'],
    ['message_user.request_user_input', null, 'user_wait'],
    ['request_user_input_async', null], ['send_message_to_user_async', 'message_user'],
    ['spawn_agent', null], ['send_input', null], ['close_agent', null], ['resume_agent', null],
    ['write_stdin', null], ['approval', null], ['agent', null], ['sleep', null],
    ['wait_agent', 'mcp__private-agent'], ['request_user_input', 'private-user'],
    ['functions.wait_agent', 'private-other'], ['mcp__private.wait_agent', null],
  ];
  const records = calls.flatMap(([name, namespace], i) => {
    const call_id = 'private-call-' + i;
    return [
      item('function_call', 10 + 2 * i, { name, namespace, call_id, arguments: 'private-arguments' }),
      item('function_call_output', 11 + 2 * i, { call_id, output: 'private-output' }),
    ];
  });
  const rows = [...base, ...records, marker('task_complete', 70)];
  const { events, timedEvents } = rollout(rows);
  assert.deepEqual(timedEvents.map(e => e.key), events.map(e => e.key));
  assert.deepEqual(timedEvents.filter(e => e.kind === 'tool').map(e => e.action), calls.map(c => c[2]));
  for (const e of timedEvents.filter(e => e.action)) {
    assert.equal(e.tool, e.action === 'agent_wait' ? 'agent' : 'approval');
    assert.equal(e.end_ms - e.start_ms, 1);
  }
  assert.equal(events[4].tool, 'other');
  assert.ok(events.every(e => !('action' in e)));
  assert.ok(!JSON.stringify(timedEvents).includes('private-'));
  assert.deepEqual(rollout(rows).timedEvents, timedEvents);
  assert.equal(parseRollout(text(rows), id).timedEvents, undefined);
});

test('timer waits require paired returns and use recorded boundaries even when interrupted', () => {
  const sleep = (n, offset) => item('function_call', offset, {
    name: n === 1 ? 'clock.sleep' : 'sleep', ...(n !== 1 && { namespace: 'clock' }),
    call_id: 'private-sleep-' + n, arguments: '{"duration_ms":600000}',
  });
  const done = (n, offset, extra) => item('function_call_output', offset, {
    call_id: 'private-sleep-' + n, output: 'private-return', ...extra,
  });
  const partial = [...base, sleep(1, 5), sleep(2, 8), done(2, 10)];
  const open = rollout(partial).timedEvents.filter(e => e.kind === 'tool');
  assert.equal(open[0].action, undefined);
  assert.equal(open[1].action, 'sleep');
  const reports = rollout([...partial, done(1, 14), sleep(3, 16), done(3, null), sleep(4, 19),
    done(4, 20, {status: 'failed'}), sleep(5, null), done(5, 21), sleep(6, 22),
    marker('turn_aborted', 25), done(6, 29)]);
  const timers = reports.timedEvents.filter(e => e.action === 'sleep');
  assert.deepEqual(timers.map(e => [e.key, e.tool, e.state, e.start_ms, e.end_ms]), [
    [open[0].key, 'other', 'complete', epoch + 5, epoch + 14],
    [open[1].key, 'other', 'complete', epoch + 8, epoch + 10],
  ]);
  assert.ok(timers.every(e => e.duration_ms === undefined));
  assert.ok(!JSON.stringify(timers).includes('private-'));
});

test('records measured turn TTFT and a single durable compaction point without inventing model usage', () => {
  const compacted = record('compacted', 50, { message: 'private-summary', replacement_history: ['private-context'] });
  const rows = [...base, message('assistant', 36), compacted, marker('context_compacted', 51),
    snapshot(60, 38), marker('task_complete', 100, { time_to_first_token_ms: 25, duration_ms: 99 })];
  const { events, timedEvents } = rollout(rows);
  assert.deepEqual(timedEvents.slice(0, events.length), events);
  const extra = timedEvents.slice(events.length);
  assert.deepEqual(extra.map(e => [e.kind, e.action, e.state, e.start_ms, e.end_ms, e.message_key]), [
    ['model', 'compaction', 'complete', undefined, epoch + 50, events[2].message_key],
    ['model', 'turn_ttft', 'complete', epoch, epoch + 25, events[0].message_key],
  ]);
  assert.ok(extra.every(e => e.round_key === events[0].key && !('usage' in e)));
  assert.deepEqual(timedEvents.filter(e => e.usage).map(e => e.usage), [counters]);
  assert.equal(new Set(timedEvents.map(e => e.key)).size, timedEvents.length);
  assert.ok(!JSON.stringify(timedEvents).includes('private-'));
  assert.deepEqual(rollout(rows).timedEvents, timedEvents);
});

test('missing, foreign, inconsistent and synthetic signals never impute wait or idle spans', () => {
  for (const extra of [
    {}, {time_to_first_token_ms: -1}, {time_to_first_token_ms: 1.25}, {time_to_first_token_ms: '2'},
    {time_to_first_token_ms: 120}, {time_to_first_token_ms: 40, duration_ms: 20},
    {time_to_first_token_ms: 20, turn_id: 'private-other'}, {time_to_first_token_ms: 20, turn_id: null},
  ]) {
    const report = rollout([...base, marker('stream_error', 4), marker('thread_queue_changed', 5),
      marker('context_compacted', 12), record('compacted', null, {message: 'private-summary'}),
      marker('task_complete', 100, extra)]);
    assert.equal(report.timedEvents, undefined);
  }
  const measured = { time_to_first_token_ms: 0, started_at: epoch / 1000 };
  const zero = rollout([meta, marker('turn_started', null), message('user', 5), marker('turn_complete', 20, measured)]);
  assert.equal(zero.timedEvents.at(-1).start_ms, epoch);
  assert.equal(zero.timedEvents.at(-1).end_ms, epoch);
  assert.equal(rollout([...base, marker('turn_aborted', 20, measured)]).timedEvents, undefined);
  assert.equal(rollout([meta, marker('task_started', 0), marker('task_complete', 100, measured)]).timedEvents, undefined);
  assert.equal(rollout([...base, marker('task_complete', 10), marker('task_started', 60000),
    message('user', 60001), marker('task_complete', 90000)]).timedEvents, undefined);
});

async function fixture(t, rows = base) {
  const root = await mkdtemp(join(tmpdir(), 'pcp-stats-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cfg = { baseUrl: 'http://localhost:3000', instanceId: 'pin_fixture', deviceId: 'fixture',
    stateDir: join(root, 'state'), codexHome: join(root, 'codex'), token: 'pcpi_' + 'c'.repeat(64),
    configFile: join(root, 'config.json') };
  const settings = { instance_id: cfg.instanceId, device_id: cfg.deviceId, client_type: 'plugin',
    purpose: 'upload', session_id: null, config: { sync_enabled: true } };
  const settingsFile = join(cfg.stateDir, 'settings.json');
  await atomic(settingsFile, JSON.stringify(settings));
  await atomic(cfg.configFile, JSON.stringify({ baseUrl: cfg.baseUrl, token: cfg.token, stateDir: cfg.stateDir }));
  const hook = { session_id: id, transcript_path: join(cfg.codexHome, 'sessions', 'rollout-' + id + '.jsonl') };
  await mkdir(join(cfg.codexHome, 'sessions'), { recursive: true });
  await writeFile(hook.transcript_path, text(rows));
  const lease = { runId: run, instanceId: cfg.instanceId, baseUrl: cfg.baseUrl, status: 'active',
    remoteId: 'ses_fixture', externalKey: cfg.deviceId + ':codex:' + id, expiresAt: new Date(Date.now() + 65000).toISOString() };
  const calls = [], batches = [];
  const server = { version: 1, verified: true };
  const request = async (url, options) => {
    const body = JSON.parse(options.body);
    const route = url.split('/').at(-1);
    calls.push({ route, body });
    if (route === 'session-stats') {
      batches.push(body);
      if (server.respond) return server.respond(body);
      return Response.json({ accepted: body.events.length });
    }
    if (route === 'lifecycle') return Response.json({});
    return Response.json({ session_id: lease.remoteId, external_key: lease.externalKey,
      verified: server.verified && !!body.expected_ids, stats_version: server.version, stats_timing_version: server.timing,
      stats_detail_version: server.detail,
      sync: { state: 'synced', source_fingerprint: body.fingerprint } });
  };
  const sync = () => syncTranscript(cfg, hook, request, lease);
  return { cfg, hook, lease, settings, settingsFile, calls, batches, server, request, sync };
}

test('local CLI consent defaults off, stays private and does not follow replacement enrollments', async t => {
  const { cfg, settingsFile, settings } = await fixture(t);
  const before = await readFile(cfg.configFile);
  const cli = action => main(['stats', action, '--config', cfg.configFile]);
  assert.equal(await configureStats(cfg, 'status'), false);
  await cli('on');
  await cli('status');
  assert.equal(await configureStats(cfg, 'status'), true);
  const directory = join(cfg.stateDir, 'session-stats');
  const flag = join(directory, (await readdir(directory))[0], 'consent.json');
  if (process.platform !== 'win32') assert.equal((await stat(flag)).mode & 0o777, 0o600);
  const consent = JSON.parse(await readFile(flag));
  assert.equal(consent.enabled, true);
  assert.match(consent.revision, /^[a-f0-9-]{36}$/);
  assert.equal(await configureStats({ ...cfg, baseUrl: 'https://other.invalid' }, 'status'), false);
  for (const change of [{ instance_id: 'pin_new' }, { device_id: 'other' }, { session_id: 'ses_limited' }, { purpose: 'resume' }]) {
    await atomic(settingsFile, JSON.stringify({ ...settings, ...change }));
    assert.equal(await configureStats(cfg, 'status'), false);
  }
  await assert.rejects(cli('on'));
  await atomic(settingsFile, JSON.stringify(settings));
  await cli('off');
  assert.equal(await configureStats(cfg, 'status'), false);
  await assert.rejects(cli('maybe'));
  assert.deepEqual(await readFile(cfg.configFile), before);
});

test('only an opted-in, verified, v1 active writer sends events, with no extra transcript fields', async t => {
  const { cfg, hook, lease, server, batches, calls, sync, request } = await fixture(t);
  await sync();
  assert.equal(batches.length, 0);
  await configureStats(cfg, 'on');
  server.version = undefined;
  lease.force = true;
  await sync();
  assert.equal(batches.length, 0);
  server.version = 1;
  server.verified = false;
  await assert.rejects(sync(), /REMOTE_TRANSCRIPT_MISMATCH/);
  assert.equal(batches.length, 0);
  server.verified = true;
  await syncTranscript(cfg, hook, request);
  assert.equal(batches.length, 0);
  // A proof for the wrong session must fail before saving a receipt.
  await assert.rejects(syncTranscript(cfg, hook, request, { ...lease, remoteId: 'ses_wrong' }),
    /REMOTE_TRANSCRIPT_MISMATCH/);
  for (const change of [{ status: 'blocked' }, { expiresAt: new Date(0).toISOString() },
    { instanceId: 'pin_wrong' }, { runId: '' }]) {
    await syncTranscript(cfg, hook, request, { ...lease, ...change });
  }
  assert.equal(batches.length, 0);
  const receipt = await sync();
  assert.equal(batches.length, 1);
  assert.equal(calls.at(-2).body.expected_ids.length, 1);
  assert.deepEqual(Object.keys(batches[0]).sort(), ['events', 'fingerprint', 'native_id', 'run_id']);
  assert.equal(batches[0].fingerprint, receipt.fingerprint);
  assert.equal(batches[0].native_id, id);
  assert.equal(batches[0].run_id, run);
  assert.ok(!JSON.stringify(batches[0]).includes('private-'));
  for (const { body, route } of calls) {
    if (route === 'sync' && body.messages.length) assert.deepEqual(body.messages, parseTranscript(text(base), id));
  }
});

const timedRows = [...base, item('function_call', 12, { name: 'collaboration.wait_agent', call_id: 'private-wait' }),
  item('function_call_output', 27, { call_id: 'private-wait', output: 'private-result' }),
  marker('task_complete', 51, {time_to_first_token_ms: 10})];

test('timing needs both numeric v1 capabilities and explicit enrollment opt-in', async t => {
  const {cfg, server, batches, calls, sync, lease} = await fixture(t, timedRows);
  server.timing = 1;
  await sync();
  assert.equal(batches.length, 0);
  await configureStats(cfg, 'on');
  server.version = undefined;
  await sync();
  assert.equal(batches.length, 0);
  server.version = 1;
  server.timing = '1';
  lease.force = true;
  const receipt = await sync();
  assert.equal(receipt.stats_timing_version, undefined);
  assert.deepEqual(batches[0].events, rollout(timedRows).events);
  lease.force = false;
  calls.length = 0;
  server.timing = 1;
  lease.runId = '7b3ac99d-b4f3-45ae-abc2-ef1234567890';
  const upgrade = await sync();
  assert.equal(upgrade.stats_timing_version, 1);
  assert.deepEqual(calls.map(x => x.route), ['sync', 'session-stats']);
  assert.deepEqual(calls[0].body.messages, []);
  assert.deepEqual(batches[1].events.map(e => e.action), ['agent_wait', 'turn_ttft']);
  assert.equal(batches[1].events[0].key, batches[0].events.at(-1).key);
  assert.equal(batches[1].events[0].tool, 'agent');
  assert.ok(!JSON.stringify(batches).includes('private-'));
  await sync();
  assert.equal(batches.length, 2);
});

test('a downgraded server receives only the original v1 projection, then upgrades the same keys on replay', async t => {
  const {cfg, server, hook, lease, batches, sync} = await fixture(t, timedRows);
  await configureStats(cfg, 'on');
  server.timing = 1;
  await sync();
  assert.deepEqual(batches[0].events, rollout(timedRows).timedEvents);
  server.timing = undefined;
  const more = [...timedRows, marker('task_started', 90, {turn_id: 'private-turn-2'}),
    message('user', 100), item('function_call', 110, {name: 'wait_agent', call_id: 'private-next'})];
  await writeFile(hook.transcript_path, text(more));
  assert.equal((await sync()).stats_timing_version, undefined);
  assert.ok(batches[1].events.every(e => !('action' in e)));
  assert.ok(batches[1].events.every(e => rollout(more).events.some(base => base.key === e.key && base.tool === e.tool)));
  server.timing = 1;
  lease.force = true;
  await sync();
  assert.ok(batches.at(-1).events.some(e => e.action === 'turn_ttft'));
  assert.ok(batches.at(-1).events.some(e => e.action === 'agent_wait' && e.state === 'running'));
});

test('a rejected cached timing capability is dropped without resending messages or losing consent', async t => {
  const {cfg, calls, server, batches, sync} = await fixture(t, timedRows);
  await configureStats(cfg, 'on');
  server.timing = 1;
  server.respond = () => Response.json({code: 'INVALID_SESSION_STATS'}, {status: 400});
  const first = await sync();
  assert.equal(first.stats_version, 1);
  assert.equal(first.stats_timing_version, undefined);
  assert.ok(batches[0].events.some(e => e.action === 'turn_ttft'));
  server.timing = undefined;
  server.respond = null;
  calls.length = 0;
  await sync();
  await sync();
  assert.deepEqual(calls.map(x => x.route), ['session-stats']);
  assert.deepEqual(batches[1].events, rollout(timedRows).events);
  assert.equal(await configureStats(cfg, 'status'), true);
  assert.equal((await observations(cfg)).sync_pending, 0);
});

test('failed and partial uploads retry without replaying transcript or accepted events', async t => {
  const rows = [...base, ...Array.from({ length: 204 }, (_, i) => message('assistant', i + 2))];
  const { cfg, hook, lease, batches, calls, request, server, sync } = await fixture(t, rows);
  await configureStats(cfg, 'on');
  server.respond = body => batches.length === 1 ? Response.json({ accepted: body.events.length })
    : Response.json({ code: 'TEMPORARY' }, { status: 503 });
  const receipt = await sync();
  assert.equal(receipt.turns, 205);
  assert.deepEqual(batches.map(batch => batch.events.length), [200, 6]);
  assert.ok(batches.every(batch => Buffer.byteLength(JSON.stringify(batch)) <= 256 * 1024));
  assert.equal((await observations(cfg)).sync_pending, 0);
  const first = calls.length;
  server.respond = () => Response.json({ accepted: 0 });
  await sync();
  assert.deepEqual(batches[2], batches[1]);
  server.respond = null;
  await atomic(lifecycleFile(cfg, id), JSON.stringify({ ...lease, transcript_path: hook.transcript_path }));
  await runLifecycle(cfg, hook, request, { poll: true });
  assert.deepEqual(batches[3], batches[1]);
  await sync();
  assert.equal(batches.length, 4);
  assert.ok(calls.slice(first).every(row => row.route === 'session-stats'));
  await writeFile(hook.transcript_path, text([...rows, marker('task_complete', 500)]));
  await sync();
  assert.equal(batches.at(-1).events.length, 1);
  assert.equal(batches.at(-1).events[0].key, batches[0].events[0].key);
  assert.equal(batches.at(-1).events[0].state, 'complete');
});

test('an opt-out during upload stops later batches and preserves sync', async t => {
  const rows = [...base, ...Array.from({ length: 201 }, (_, i) => message('assistant', i + 2))];
  const { cfg, batches, sync, server } = await fixture(t, rows);
  await configureStats(cfg, 'on');
  server.respond = async body => {
    await configureStats(cfg, 'off');
    return Response.json({ accepted: body.events.length });
  };
  assert.equal((await sync()).turns, 202);
  await sync();
  assert.equal(batches.length, 1);
  assert.equal((await observations(cfg)).sync_pending, 0);
});

test('a fresh writer verifies its own run before retrying an unchanged rollout', async t => {
  const { cfg, calls, server, lease, sync } = await fixture(t);
  await configureStats(cfg, 'on');
  server.respond = () => Response.json({ code: 'STATS_UNVERIFIED' }, { status: 409 });
  const first = await sync();
  assert.equal(first.run_id, run);
  calls.length = 0;
  server.respond = null;
  lease.runId = '34e7b9e2-f87a-4df5-9257-bebf4c9c81d9';
  const second = await sync();
  assert.equal(second.fingerprint, first.fingerprint);
  assert.equal(second.run_id, lease.runId);
  assert.deepEqual(calls.map(row => row.route), ['sync', 'session-stats']);
  assert.equal(calls[0].body.expected_ids.length, 1);
  assert.deepEqual(calls[0].body.messages, []);
  assert.ok(calls.every(row => row.body.run_id === lease.runId));
  assert.equal(JSON.parse(await readFile(join(cfg.stateDir, 'receipts', id + '.json'))).run_id, lease.runId);
  await sync();
  assert.equal(calls.length, 2);
});

test('consent and settings changes recheck capabilities without resending the transcript', async t => {
  const { cfg, settings, settingsFile, calls, sync, server } = await fixture(t);
  await sync();
  calls.length = 0;
  server.version = undefined;
  await configureStats(cfg, 'on');
  await sync();
  await sync();
  assert.deepEqual(calls.map(row => row.route), ['sync']);
  assert.deepEqual(calls[0].body.messages, []);
  await configureStats(cfg, 'off');
  await sync();
  assert.equal(calls.length, 1);
  server.version = 1;
  await configureStats(cfg, 'on');
  await sync();
  assert.deepEqual(calls.map(row => row.route), ['sync', 'sync', 'session-stats']);
  await atomic(settingsFile, JSON.stringify({ ...settings, revision: 2 }));
  await sync();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.at(-1).body.messages, []);
  assert.ok(calls.at(-1).body.expected_ids);
});

test('idle polling never reacquires a lease for changed consent or an old capability', async t => {
  const { cfg, lease, calls, hook, request, sync, server } = await fixture(t);
  server.version = undefined;
  await sync();
  await configureStats(cfg, 'on');
  server.version = 1;
  calls.length = 0;
  const state = { ...lease, transcript_path: hook.transcript_path };
  await atomic(lifecycleFile(cfg, id), JSON.stringify({ ...state, expiresAt: new Date(0).toISOString() }));
  await runLifecycle(cfg, hook, request, { poll: true });
  assert.deepEqual(calls, []);
  await atomic(lifecycleFile(cfg, id), JSON.stringify(state));
  await runLifecycle(cfg, hook, request, { poll: true });
  assert.deepEqual(calls.map(row => row.route), ['sync', 'session-stats']);
  assert.deepEqual(calls[0].body.messages, []);
});

test('a failed optional recheck leaves the verified transcript available', async t => {
  const { cfg, lease, hook, sync, calls } = await fixture(t);
  const receipt = await sync();
  await configureStats(cfg, 'on');
  assert.deepEqual(await syncTranscript(cfg, hook, async () => { throw Error('offline'); }, lease), receipt);
  assert.equal((await observations(cfg)).sync_pending, 0);
  calls.length = 0;
  await sync();
  assert.deepEqual(calls.map(row => row.route), ['sync', 'session-stats']);
});

test('a server-side opt-out drops just the capability and checks again after a delay', async t => {
  const { cfg, sync, calls, server } = await fixture(t);
  await configureStats(cfg, 'on');
  server.respond = () => Response.json({ code: 'STATS_DISABLED' }, { status: 409 });
  const receipt = await sync();
  assert.equal(receipt.stats_version, undefined);
  assert.equal(receipt.run_id, run);
  calls.length = 0;
  await sync();
  assert.deepEqual(calls, []);
  server.respond = null;
  await atomic(join(cfg.stateDir, 'receipts', id + '.json'), JSON.stringify({ ...receipt, verified_at: Date.now() - 61000 }));
  await sync();
  assert.deepEqual(calls.map(row => row.route), ['sync', 'session-stats']);
  assert.deepEqual(calls[0].body.messages, []);
  assert.equal((await observations(cfg)).sync_pending, 0);
});

test('a verified upload parses a record once, and a complete cached retry does not parse it again', async t => {
  const { cfg, sync } = await fixture(t);
  await configureStats(cfg, 'on');
  const parse = JSON.parse, header = JSON.stringify(meta);
  let count = 0;
  t.mock.method(JSON, 'parse', (value, ...args) => {
    if (value === header) count++;
    return parse(value, ...args);
  });
  await sync();
  assert.equal(count, 1);
  await sync();
  assert.equal(count, 1);
});

test('slow stats batches resume at the first unaccepted event on the next hook', async t => {
  const rows = [...base, ...Array.from({ length: 604 }, (_, i) => message('assistant', i + 2))];
  const { cfg, batches, sync, server, calls } = await fixture(t, rows);
  await configureStats(cfg, 'on');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  server.respond = body => {
    now += 5500;
    return Response.json({ accepted: body.events.length });
  };
  await sync();
  assert.deepEqual(batches.map(batch => batch.events.length), [200, 200, 200]);
  calls.length = 0;
  await sync();
  assert.deepEqual(calls.map(row => row.route), ['session-stats']);
  assert.equal(batches.at(-1).events.length, 6);
  assert.equal(new Set(batches.flatMap(batch => batch.events.map(event => event.key))).size, 606);
});

test('requires a verified detail capability, reuses the same IDs and downgrades without replaying messages', async t => {
  const rows = [...base, item('function_call',3,{name:'exec_command',call_id:'a',arguments:{cmd:'ls private-file'}}),
    item('function_call_output',5,{call_id:'a'}),marker('task_complete',10,{time_to_first_token_ms:1})];
  const {cfg,batches,calls,sync,server,lease} = await fixture(t,rows);
  await configureStats(cfg,'on');
  server.timing=1;
  server.detail='1';
  assert.equal((await sync()).stats_detail_version,undefined);
  assert.deepEqual(batches[0].events,rollout(rows).timedEvents);
  server.detail=1;
  lease.runId='7b3ac99d-b4f3-45ae-abc2-ef1234567890';
  calls.length=0;
  const updated=await sync();
  assert.equal(updated.stats_detail_version,1);
  assert.deepEqual(calls.map(c=>c.route),['sync','session-stats']);
  assert.deepEqual(calls[0].body.messages,[]);
  assert.equal(batches[1].events.length,1);
  assert.deepEqual(batches[1].events[0].detail,{name:'exec_command',commands:['ls']});
  assert.equal(batches[1].events[0].key,batches[0].events[2].key);
  await sync();
  assert.equal(batches.length,2);
  const second=await fixture(t,rows);
  await configureStats(second.cfg,'on');
  second.server.timing=second.server.detail=1;
  second.server.respond=()=>Response.json({code:'INVALID_SESSION_STATS'},{status:400});
  const fallback=await second.sync();
  assert.equal(fallback.stats_detail_version,undefined);
  assert.equal(fallback.stats_timing_version,1);
  second.server.respond=null;
  second.calls.length=0;
  await second.sync();
  assert.deepEqual(second.calls.map(c=>c.route),['session-stats']);
  assert.deepEqual(second.batches[1].events,rollout(rows).timedEvents);
  assert.equal(await configureStats(second.cfg,'status'),true);
});

test('web-heavy uploads stay within both limits and resume from the last accepted batch',async t=>{
  const path = 'safe/'.repeat(52);
  const sources = [1,2,3,4].map(i=>({url:'https://example.org/'+path+i+'?omit=private-content'}));
  const rows=[...base,...Array.from({length:203},(_,i)=>item('web_search_call',i+5,{
    id:'web'+i,action:{type:'search',sources},
  }))];
  const {cfg,server,batches,sync,calls}=await fixture(t,rows);
  await configureStats(cfg,'on');
  server.detail=server.timing=1;
  server.respond=body=>batches.length===2?Response.json({code:'RETRY'},{status:503})
    :Response.json({accepted:body.events.length});
  await sync();
  assert.equal(batches.length,2);
  assert.ok(batches[0].events.length<200);
  assert.equal(batches[0].events.at(-1).detail.sources.length,4);
  calls.length=0;
  await sync();
  assert.deepEqual(calls.map(c=>c.route),['session-stats']);
  assert.deepEqual(batches[2],batches[1]);
  assert.deepEqual([...batches[0].events,...batches[2].events],rollout(rows).detailedEvents);
  for(const body of batches) {
    assert.ok(Buffer.byteLength(JSON.stringify(body))<=256*1024);
    assert.ok(body.events.length<=200);
    assert.doesNotMatch(JSON.stringify(body),/private-/);
  }
});
