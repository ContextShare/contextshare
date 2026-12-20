import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json } from './lib/instance.mjs';
import { heartbeatLifecycles, lifecycleFile } from './lib/lifecycle.mjs';
import { refreshActivity, refreshAllActivity, trackActivity } from './lib/bound-presence.mjs';
import { track } from './lib/transcript.mjs';
import { windowsWaitReporter } from './lib/windows-presence.mjs';

// Use native platform detection on the Windows release runner. Exercise
// the same code on Jenkins with a synthetic clock and temporary rollout.
const platform = process.platform === 'win32' ? undefined : 'win32';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pcp Windows presence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID();
  const cfg = { stateDir: join(root, 'state'), codexHome: root, baseUrl: 'https://pcp.example', token: 'fixture-secret' };
  const settings = { instance_id: 'i', device_id: 'd', purpose: 'upload', session_id: null, config: { sync_enabled: true } };
  const write = (dir, data) => atomic(join(cfg.stateDir, dir, id + '.json'), JSON.stringify(data));
  await atomic(join(cfg.stateDir, 'settings.json'), JSON.stringify(settings));
  const path = join(root, 'sessions', 'rollout-' + id + '.jsonl');
  await atomic(path, JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n');
  const file = await track(cfg, { session_id: id, transcript_path: path });
  const f = { id, cfg, file, settings, now: Date.now(), reports: [], accepted: true, write };
  const runtime = { platform, now: () => f.now };
  const state = f.state = { status: 'active', runId: randomUUID(), remoteId: 'ses_fixture', instanceId: 'i',
    baseUrl: cfg.baseUrl, externalKey: 'd:codex:' + id, transcript_path: file };
  f.renew = async () => {
    state.expiresAt = new Date(f.now + 65_000).toISOString();
    await write('lifecycle', state);
  };
  await f.renew();
  f.notify = (type, turn = 'turn-one') => trackActivity(cfg, {
    session_id: id, transcript_path: file, turn_id: turn, hook_event_name: type, prompt: 'fixture-secret',
  }, file, undefined, runtime);
  f.append = (payload, type = 'event_msg', at = f.now) =>
    appendFile(file, JSON.stringify({ type, timestamp: new Date(at), payload }) + '\n');
  f.refresh = async () => {
    const count = f.reports.length;
    await refreshActivity(cfg, id, settings, async (url, opts) => {
      assert.equal(url, cfg.baseUrl + '/api/v1/plugin/presence');
      assert.doesNotMatch(opts.body, /fixture-secret|rollout-|turn-one-secret|activity-waits|ses_fixture/);
      f.reports.push(JSON.parse(opts.body));
      return Response.json({ lease_accepted: f.accepted, cutoffSeconds: f.cutoffSeconds });
    }, runtime);
    return f.reports[count]?.lease;
  };
  return f;
}

test('a previous watcher cannot see or end the new Windows presence, including during an upgrade', async t => {
  const f = await fixture(t);
  const runtime = { platform, now: () => f.now };
  const request = async (_, opts) => {
    f.reports.push(JSON.parse(opts.body));
    return Response.json({ lease_accepted: true });
  };
  await f.notify('UserPromptSubmit');
  await refreshAllActivity(f.cfg, request, runtime);
  const first = f.reports[0].lease;
  assert.equal(first.activity, 'working');
  for (const dir of ['activity', 'activity-acks']) {
    assert.equal(await json(join(f.cfg.stateDir, dir, f.id + '.json'), null), null);
  }
  // An older hook can still write legacy files. Its acknowledgments never
  // supersede a Windows lease, even when both directories contain this ID.
  await f.write('activity', { run: first.run, closed: true });
  await f.write('activity-acks', { run: first.run, baseUrl: f.cfg.baseUrl, instanceId: 'i', ended: true });
  await refreshAllActivity(f.cfg, request, runtime);
  assert.deepEqual(f.reports.map(r => r.lease), [first, { ...first, start: false }]);
  await atomic(join(f.cfg.stateDir, 'settings.json'), JSON.stringify({ ...f.settings, config: { sync_enabled: false } }));
  await refreshAllActivity(f.cfg, request, runtime);
  assert.equal(f.reports.length, 2);
});

test('pre-upgrade completions still drain once without reviving a legacy lease', async t => {
  const f = await fixture(t);
  const runtime = { platform, now: () => f.now };
  const request = async (_, opts) => {
    f.reports.push(JSON.parse(opts.body));
    return Response.json({ lease_accepted: true });
  };
  await f.write('activity', { run: randomUUID(), activity: 'working' });
  const hash = createHash('sha256').update('old-turn').digest('hex');
  await atomic(join(f.cfg.stateDir, 'completions', f.id, hash + '.json'), JSON.stringify('old-turn'));
  await refreshAllActivity(f.cfg, request, runtime);
  await refreshAllActivity(f.cfg, request, runtime);
  assert.deepEqual(f.reports, [{ native_id: f.id, completions: ['old-turn'] }]);
});

test('Windows prompt after plugin upgrade lights the matching session and requires a current receipt to claim sync', async t => {
  const f = await fixture(t);
  await f.append({ type: 'task_complete', turn_id: 'old' }, 'event_msg', f.now - 1);
  await f.notify('UserPromptSubmit'); // No SessionStart in this version.
  const first = await f.refresh();
  assert.deepEqual(first, { run: first.run, start: true, state: 'unsynced', activity: 'working' });
  const fingerprint = createHash('sha256').update(await readFile(f.file)).digest('hex');
  const receipt = { baseUrl: f.cfg.baseUrl, instance_id: 'i', session_id: 'ses_fixture', fingerprint };
  await f.write('receipts', { ...receipt, run_id: randomUUID() });
  assert.equal((await f.refresh()).state, 'unsynced');
  await f.write('receipts', { ...receipt, run_id: f.state.runId });
  assert.deepEqual(await f.refresh(), { run: first.run, start: false, state: 'synced', activity: 'working' });
  assert.equal(f.reports.at(-1).source_fingerprint, fingerprint);
  f.now += 40_000;
  await f.append({ type: 'function_call', arguments: 'fixture-secret' }, 'response_item');
  f.now += 10_000;
  assert.deepEqual(await f.refresh(), { run: first.run, start: false, state: 'unsynced', activity: 'working' });
  await f.renew();
  f.now += 35_000;
  await f.append({ type: 'message', content: 'fixture-secret' }, 'response_item');
  await f.append({ type: 'token_count', turn_id: 'other-turn' });
  await f.append({ type: 'token_count' }, 'event_msg', f.now + 5_000);
  assert.deepEqual(await f.refresh(), { run: first.run, start: false, state: 'closed' });
  assert.equal(await f.refresh(), undefined);
  assert.equal(f.reports.length, 5);
});

test('Windows hard crash expires at 30s by default, a new prompt starts a new run and a delayed Stop cannot stop it', async t => {
  const f = await fixture(t);
  await f.notify('SessionStart');
  assert.equal(await f.refresh(), undefined);
  await f.notify('UserPromptSubmit');
  const first = await f.refresh();
  f.now += 29_999;
  assert.equal((await f.refresh()).activity, 'working');
  f.now++;
  assert.equal((await f.refresh()).state, 'closed');
  await f.notify('UserPromptSubmit', 'next');
  const second = await f.refresh();
  assert.notEqual(second.run, first.run);
  assert.equal(second.start, true);
  await f.notify('Stop');
  assert.equal((await f.refresh()).activity, 'working');
  assert.deepEqual(f.reports.at(-1).completions, ['turn-one']);
  await f.notify('Stop', 'next');
  assert.equal((await f.refresh()).activity, 'idle');
  assert.deepEqual(f.reports.at(-1).completions, ['next']);
  assert.equal((await f.refresh()).state, 'closed');
  await f.notify('UserPromptSubmit', 'third');
  assert.equal((await f.refresh()).activity, 'working');
  await f.notify('SessionEnd');
  assert.equal((await f.refresh()).state, 'closed');
  assert.equal(await f.refresh(), undefined);
});

test('a quiet subagent wait resumes with a fresh presence lease only after same-writer evidence returns', async t => {
  const f = await fixture(t);
  await f.notify('UserPromptSubmit');
  const original = await f.refresh();
  f.now += 45_000;
  assert.equal((await f.refresh()).state, 'closed');
  f.now += 12 * 60_000;
  await f.append({ type: 'function_call_output', output: 'fixture-secret' }, 'response_item');
  assert.equal(await f.refresh(), undefined); // No live writer yet.
  await f.renew();
  const resumed = await f.refresh();
  assert.equal(resumed.start, true);
  assert.equal(resumed.activity, 'working');
  assert.notEqual(resumed.run, original.run);
  assert.deepEqual(await f.refresh(), { ...resumed, start: false });
  f.now += 45_000;
  assert.deepEqual(await f.refresh(), { run: resumed.run, start: false, state: 'closed' });
  await f.append({ type: 'turn_aborted', turn_id: 'turn-one' });
  assert.equal(await f.refresh(), undefined);
  f.now += 1_000;
  await f.append({ type: 'token_count', turn_id: 'turn-one' });
  assert.equal(await f.refresh(), undefined);
  assert.equal(f.reports.length, 5);
});

test('a rejected quiet close, replacement writer, or day-old silent turn cannot reactivate itself', async t => {
  for (const reason of ['rejected', 'replaced', 'expired']) {
    const f = await fixture(t);
    await f.notify('UserPromptSubmit');
    await f.refresh();
    f.now += 45_000;
    f.accepted = reason !== 'rejected';
    assert.equal((await f.refresh()).state, 'closed');
    f.accepted = true;
    if (reason === 'replaced') f.state.runId = randomUUID();
    if (reason === 'expired') f.now += 86_400_000;
    await f.renew();
    await f.append({ type: 'token_count', turn_id: 'turn-one' });
    assert.equal(await f.refresh(), undefined);
    assert.equal(f.reports.length, 2);
  }
});

test('a missed Stop, interrupted turn or unexpected new turn ends activity even with later tool output', async t => {
  for (const type of ['task_complete', 'turn_complete', 'turn_completed', 'turn_aborted', 'turn_started']) {
    const f = await fixture(t);
    await f.notify('UserPromptSubmit');
    await f.refresh();
    f.now += 100;
    await f.append({ type, turn_id: type === 'turn_started' ? 'other' : 'turn-one' });
    await f.append({ type: 'function_call_output', output: 'fixture-secret' }, 'response_item');
    assert.equal((await f.refresh()).activity, 'idle');
    assert.equal((await f.refresh()).state, 'closed');
  }
});

test('Windows evidence cannot move to a changed writer, binding, path or rejected lease', async t => {
  const f = await fixture(t);
  await f.notify('UserPromptSubmit');
  await f.refresh();
  f.state.runId = randomUUID();
  await f.renew();
  assert.equal((await f.refresh()).state, 'closed');
  await f.notify('UserPromptSubmit', 'second');
  f.settings.device_id = 'elsewhere';
  assert.equal(await f.refresh(), undefined);
  f.settings.device_id = 'd';
  f.settings.config.sync_enabled = false;
  assert.equal(await f.refresh(), undefined);
  f.settings.config.sync_enabled = true;
  await f.write('sessions', { session_id: f.id, transcript_path: f.file + '.other' });
  assert.equal(await f.refresh(), undefined);
  await f.write('sessions', { session_id: f.id, transcript_path: f.file });
  f.state.status = 'blocked';
  await f.renew();
  assert.equal(await f.refresh(), undefined);
  f.state.status = 'active';
  await f.renew();
  f.accepted = false;
  assert.equal((await f.refresh()).activity, 'working');
  assert.equal(await f.refresh(), undefined);
  assert.equal(f.reports.length, 3);
});

test('the same verified Approval waiter can sustain a quiet turn only until its fresh heartbeat expires', async t => {
  const f = await fixture(t);
  const bound = { native_id: f.id, device_id: 'd', instance_id: 'i', run_id: f.state.runId, session_id: f.state.remoteId };
  await f.notify('UserPromptSubmit');
  await f.refresh();
  const report = await windowsWaitReporter(f.cfg, bound);
  for (let i = 0; i < 5; i++) {
    f.now += 20_000;
    await report(f.now, f.now + 65_000);
    assert.equal((await f.refresh()).activity, 'working');
  }
  const state = await json(join(f.cfg.stateDir, 'lifecycle', f.id + '.json'));
  assert.deepEqual(state, f.state); // No authority to renew the lifecycle.
  f.now += 45_000;
  assert.equal((await f.refresh()).state, 'closed');
  await f.renew();
  await f.notify('UserPromptSubmit', 'second');
  await f.refresh();
  f.now += 46_000;
  await report(f.now, f.now + 65_000);
  assert.equal((await f.refresh()).state, 'closed');
});

test('Windows desktop watcher recovers a missed prompt on its registered session and stops on abort', async t => {
  const f = await fixture(t);
  const runtime = { platform, now: () => f.now };
  const tick = () => refreshAllActivity(f.cfg, async (url, opts) => {
    assert.equal(url, f.cfg.baseUrl + '/api/v1/plugin/presence');
    assert.doesNotMatch(opts.body, /fixture-secret|rollout-|turn-one|ses_fixture/);
    f.reports.push(JSON.parse(opts.body));
    return Response.json({ lease_accepted: true, cutoffSeconds: 30 });
  }, runtime);
  await f.append({ type: 'task_started', turn_id: 'turn-one' });
  await tick();
  const first = f.reports[0].lease;
  assert.equal(first.start, true);
  assert.equal(first.activity, 'working');
  f.now += 5000;
  await tick();
  assert.deepEqual(f.reports[1].lease, { ...first, start: false });
  await f.append({ type: 'turn_aborted', turn_id: 'turn-one' });
  await tick();
  assert.equal(f.reports[2].lease.activity, 'idle');
  await tick();
  assert.equal(f.reports[3].lease.state, 'closed');
  await tick();
  assert.equal(f.reports.length, 4);
  f.now += 5000;
  await f.append({ type: 'turn_started', turn_id: 'next' });
  await tick();
  assert.notEqual(f.reports[4].lease.run, first.run);
  await f.notify('Stop', 'next');
  await tick();
  assert.equal(f.reports[5].lease.activity, 'idle');
  assert.deepEqual(f.reports[5].completions, ['next']);
  assert.deepEqual(await json(join(f.cfg.stateDir, 'lifecycle', f.id + '.json')), f.state);
});

test('recovery ignores idle registrations, old markers, unbound sessions and replacement writers', async t => {
  const f = await fixture(t);
  await f.append({ type: 'task_started', turn_id: 'old' }, 'event_msg', f.now - 30_000);
  await f.append({ type: 'message', content: 'fixture-secret' }, 'response_item');
  assert.equal(await f.refresh(), undefined);
  await f.append({ type: 'task_started', turn_id: 'turn-one' });
  f.settings.session_id = 'another-session';
  assert.equal(await f.refresh(), undefined);
  f.settings.session_id = null;
  assert.equal((await f.refresh()).activity, 'working');
  f.state.runId = randomUUID();
  await f.renew();
  assert.equal((await f.refresh()).state, 'closed');
  assert.equal(await f.refresh(), undefined);
});

test('Windows evidence follows the server cutoff and rejects invalid values', async t => {
  for (const [value, cutoff] of [[20, 20], [60, 60], [19, 30], [301, 30], ['120', 30]]) {
    const f = await fixture(t);
    f.cutoffSeconds = value;
    await f.notify('UserPromptSubmit');
    assert.equal((await f.refresh()).activity, 'working');
    f.now += cutoff * 1000 - 1;
    assert.equal((await f.refresh()).activity, 'working');
    f.now++;
    assert.equal((await f.refresh()).state, 'closed');
  }
});

test('watcher restart during ongoing work requires a fresh event on that same turn', async t => {
  const f = await fixture(t);
  await f.append({ type: 'task_started', turn_id: 'turn-one' }, 'event_msg', f.now - 90_000);
  await f.append({ type: 'token_count', turn_id: 'elsewhere' });
  assert.equal(await f.refresh(), undefined);
  await f.append({ type: 'token_count', turn_id: 'turn-one' });
  assert.equal((await f.refresh()).activity, 'working');
});

test('Windows Desktop recovers a long turn with a stale file time and fresh native work', async t => {
  const f = await fixture(t);
  const ids = { thread_id: f.id, turn_id: 'turn-one-secret' };
  const start = new Date(f.now - 40 * 60_000);
  await f.append({ type: 'task_started', turn_id: ids.turn_id }, 'event_msg', start);
  // Large results can move the start several blocks behind the tail. A
  // Windows editor can keep the launch-time mtime while appending records.
  await f.append({ type: 'custom_tool_call_output', output: 'x'.repeat(3 * 1024 * 1024) }, 'response_item', start);
  await f.append({ ...ids, type: 'item_completed', item: { type: 'CommandExecution', command: 'fixture-secret' } });
  await utimes(f.file, start, start);
  const first = await f.refresh();
  assert.deepEqual(first, { run: first.run, start: true, state: 'unsynced', activity: 'working' });
  f.now += 31_000;
  await f.append({ ...ids, usage: { total_tokens: 34 } }, 'token_usage_record');
  assert.deepEqual(await f.refresh(), { ...first, start: false });
  f.now += 31_000;
  assert.equal((await f.refresh()).state, 'closed');
  await f.append({ ...ids, type: 'item_completed', item: { type: 'SubAgentActivity' } });
  const resumed = await f.refresh();
  assert.equal(resumed.activity, 'working');
  assert.notEqual(resumed.run, first.run);
  await f.append({ type: 'task_complete', turn_id: ids.turn_id });
  await f.append({ ...ids, type: 'item_completed', item: { type: 'Reasoning' } });
  assert.equal((await f.refresh()).activity, 'idle');
  assert.equal((await f.refresh()).state, 'closed');
  assert.equal(await f.refresh(), undefined);
});

test('only a matching recent thread and turn can recover an older native start', async t => {
  const f = await fixture(t);
  const ids = { thread_id: f.id, turn_id: 'turn-one' };
  const work = { ...ids, type: 'item_completed', item: { type: 'FileChange' } };
  await f.append({ type: 'task_started', turn_id: ids.turn_id }, 'event_msg', f.now - 90_000);
  await f.append({ type: 'token_count' });
  await f.append({ type: 'function_call' }, 'response_item');
  await f.append({ ...work, thread_id: randomUUID() });
  await f.append({ ...work, thread_id: undefined });
  await f.append({ ...work, turn_id: 'other-turn' });
  await f.append({ ...work, turn_id: undefined });
  await f.append({ ...work, item: { type: 'UserMessage' } });
  await f.append({ ...work, item: null });
  await f.append(work, 'event_msg', f.now + 1);
  await f.append(work, 'event_msg', f.now - 30_000);
  await f.append({ ...ids, usage: { total_tokens: '5' } }, 'token_usage_record');
  await f.append({ ...ids, thread_id: randomUUID(), usage: { total_tokens: 5 } }, 'token_usage_record');
  assert.equal(await f.refresh(), undefined);
  await f.append({ ...ids, usage: { total_tokens: 5 } }, 'token_usage_record');
  f.state.expiresAt = new Date(f.now).toISOString();
  await f.write('lifecycle', f.state);
  assert.equal(await f.refresh(), undefined);
  await f.renew();
  assert.equal((await f.refresh()).activity, 'working');
  f.now += 31_000;
  await f.append({ ...work, thread_id: randomUUID() });
  assert.equal((await f.refresh()).state, 'closed');
});

test('a remote activity report cannot skip a stop or invent a turn start beyond the tail', async t => {
  const f = await fixture(t);
  const ids = { thread_id: f.id, turn_id: 'turn-one' };
  const work = { ...ids, type: 'item_completed', item: { type: 'WebSearch' } };
  await f.append(work);
  assert.equal(await f.refresh(), undefined);
  await f.append({ type: 'task_started', turn_id: ids.turn_id }, 'event_msg', f.now - 50_000);
  await f.append({ type: 'turn_aborted', turn_id: ids.turn_id }, 'event_msg', f.now - 40_000);
  await f.append({ type: 'message', content: 'z'.repeat(1024 * 1024) }, 'response_item');
  await f.append(work);
  assert.equal(await f.refresh(), undefined);
  assert.equal(f.reports.length, 0);
});

async function writerFixture(t) {
  const f = await fixture(t);
  Object.assign(f.cfg, { deviceId: f.settings.device_id, instanceId: f.settings.instance_id });
  f.runtime = { platform, now: () => f.now };
  f.calls = [];
  f.read = () => json(lifecycleFile(f.cfg, f.id));
  f.event = (turn = 'turn-one', thread = f.id) => f.append({
    type: 'item_completed', thread_id: thread, turn_id: turn,
    item: { type: 'CommandExecution', command: 'fixture-secret' },
  });
  f.beat = (response = async () => Response.json({
    session_id: f.state.remoteId, external_key: f.state.externalKey,
    lease: { run_id: f.state.runId, expires_at: new Date(f.now + 65_000) },
  })) => heartbeatLifecycles(f.cfg, (url, options) => {
    f.calls.push({ url, body: JSON.parse(options.body) });
    return response();
  }, undefined, f.runtime);
  return f;
}

test('native Windows work keeps the same writer through a 107 second sync delay and compaction', async t => {
  const f = await writerFixture(t);
  const start = new Date(f.now - 2 * 60 * 60_000);
  await f.append({ type: 'task_started', turn_id: 'turn-one' }, 'event_msg', start);
  await f.event();
  const first = await f.refresh();
  for (let i = 1; i <= 5; i++) {
    f.now += 20_000;
    if (i === 3) {
      await trackActivity(f.cfg, { session_id: f.id, hook_event_name: 'SessionStart', source: 'compact' },
        f.file, undefined, f.runtime);
      await f.append({ thread_id: f.id, turn_id: 'turn-one', type: 'item_completed', item: { type: 'ContextCompaction' } });
    } else if (i === 4) {
      await f.append({ thread_id: f.id, turn_id: 'turn-one', usage: { total_tokens: 12 } }, 'token_usage_record');
    } else await f.event();
    await utimes(f.file, start, start);
    await f.beat();
    await f.beat(); // Identical evidence must not renew twice.
    assert.equal(f.calls.length, i);
    assert.deepEqual(f.calls.at(-1), { url: f.cfg.baseUrl + '/api/v1/plugin/lifecycle',
      body: { native_id: f.id, run_id: f.state.runId, action: 'heartbeat' } });
    assert.deepEqual(await f.read(), { ...f.state, expiresAt: new Date(f.now + 65_000).toISOString(), writerEventAt: f.now });
    assert.deepEqual(await f.refresh(), { ...first, start: false });
  }
  f.now += 7000;
  assert.deepEqual(await f.refresh(), { ...first, start: false });
  f.now += 23_000;
  await f.beat();
  assert.equal(f.calls.length, 5);
  assert.equal((await f.refresh()).state, 'closed');
});

test('the Windows watcher cannot renew on a prompt, presence, wait, foreign work or stale event', async t => {
  const f = await writerFixture(t);
  await f.notify('UserPromptSubmit');
  await f.refresh();
  const wait = await windowsWaitReporter(f.cfg, { native_id: f.id, device_id: 'd', instance_id: 'i',
    run_id: f.state.runId, session_id: f.state.remoteId });
  await f.beat();
  await f.event();
  f.now += 30_000;
  await wait(f.now, f.now + 65_000);
  await f.event('another-turn');
  await f.event('turn-one', randomUUID());
  await f.append({ type: 'token_count' });
  await f.append({ type: 'custom_tool_call' }, 'response_item');
  await f.append({ type: 'item_completed', thread_id: f.id, turn_id: 'turn-one', item: { type: 'UserMessage' } });
  assert.equal((await f.refresh()).activity, 'working');
  await f.beat();
  assert.equal(f.calls.length, 0);
  await f.event();
  await f.beat();
  assert.equal(f.calls.length, 1);
  f.now += 2000;
  await f.append({ type: 'turn_completed', turn_id: 'turn-one' });
  await f.event();
  await f.beat();
  assert.equal(f.calls.length, 1);
});

test('a Windows heartbeat cannot resuscitate expired, closing, rejected or changed writers', async t => {
  for (const reason of ['expired', 'ended', 'pending', 'disabled', 'moved', 'replacement', 'rejected', 'different account']) {
    const f = await writerFixture(t);
    await f.notify('UserPromptSubmit');
    f.accepted = reason !== 'rejected';
    await f.refresh();
    f.now += 20_000;
    if (reason === 'expired') f.now += 45_000;
    if (reason === 'ended') await f.notify('SessionEnd');
    if (reason === 'pending') await atomic(join(f.cfg.stateDir, 'pending-ends', f.id + '-' + f.state.runId + '.json'),
      JSON.stringify(f.state));
    if (reason === 'disabled') await atomic(join(f.cfg.stateDir, 'settings.json'),
      JSON.stringify({ ...f.settings, config: { sync_enabled: false } }));
    if (reason === 'moved') await f.write('sessions', { session_id: f.id, transcript_path: f.file + '.other' });
    if (reason === 'replacement') await f.write('lifecycle', { ...f.state, runId: randomUUID() });
    if (reason === 'different account') f.cfg.instanceId = 'different';
    await f.event();
    await f.beat();
    assert.deepEqual(f.calls, [], reason);
  }
});

test('a failed or mismatched Windows heartbeat cannot extend local authority or overwrite a newer registration', async t => {
  const f = await writerFixture(t);
  await f.notify('UserPromptSubmit');
  f.now += 20_000;
  await f.event();
  await f.beat(() => Response.json({ code: 'SESSION_LOCK_REQUIRED' }, { status: 409 }));
  await f.beat(() => Response.json({ session_id: f.state.remoteId, external_key: f.state.externalKey,
    lease: { run_id: randomUUID(), expires_at: new Date(f.now + 65_000) } }));
  assert.deepEqual(await f.read(), f.state);
  const newer = { ...f.state, runId: randomUUID() };
  await f.beat(async () => {
    await f.write('lifecycle', newer);
    return Response.json({ session_id: f.state.remoteId, external_key: f.state.externalKey,
      lease: { run_id: f.state.runId, expires_at: new Date(f.now + 65_000) } });
  });
  assert.deepEqual(await f.read(), newer);
  assert.equal(f.calls.length, 3);
});
