import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedHook, hookNetwork } from './hooks/instance-hook.mjs';
import { hookContext, refreshContext } from './lib/context.mjs';
import { json } from './lib/instance.mjs';
import { busyRevision, lifecycleFile, runLifecycle } from './lib/lifecycle.mjs';

const timeout = () => new DOMException('private timeout details', 'TimeoutError');

test('startup and prompt share one deadline across requests while honoring shorter limits', async () => {
  for (const hook_event_name of ['SessionStart', 'UserPromptSubmit']) {
    const clock = new AbortController(), shorter = new AbortController();
    const seen = [], budgets = [];
    const { request } = hookNetwork({ hook_event_name }, (_, options) => seen.push(options.signal), ms => {
      budgets.push(ms);
      return clock.signal;
    });
    await request('first', { signal: shorter.signal });
    await request('second', { signal: new AbortController().signal });
    shorter.abort();
    assert.equal(seen[0].aborted, true);
    assert.equal(seen[1].aborted, false);
    clock.abort(timeout());
    assert.equal(seen[1].reason, clock.signal.reason);
    await assert.rejects(request('third'), { name: 'TimeoutError' });
    assert.equal(seen.length, 2);
    assert.deepEqual(budgets, [45_000]);
  }
  for (const hook_event_name of ['Stop', 'SessionEnd']) {
    const send = () => {};
    assert.equal(hookNetwork({ hook_event_name }, send, () => assert.fail()).request, send);
  }
});

function message(n) {
  return JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: 'Turn ' + n } }) + '\n';
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pcp-hook-deadline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cfg = { baseUrl: 'https://fixture.invalid', token: 'pcpi_' + 'a'.repeat(64), instanceId: 'pin_test',
    deviceId: 'device', stateDir: join(dir, 'state'), codexHome: join(dir, 'codex') };
  const id = randomUUID(), sessions = join(cfg.codexHome, 'sessions');
  const hook = { session_id: id, task_title: 'Review sync timing', hook_event_name: 'UserPromptSubmit',
    transcript_path: join(sessions, 'rollout-' + id + '.jsonl') };
  await mkdir(sessions, { recursive: true });
  await writeFile(hook.transcript_path, JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n' + message(0));
  const expires_at = new Date(Date.now() + 300000).toISOString();
  const home = { session_id: 'ses_home', external_key: 'device:codex:' + id, task_id: 'tsk_one' };
  const request = async (url, options) => {
    if (url.endsWith('/lifecycle')) return Response.json({ ...home, lease: { expires_at } });
    if (url.endsWith('/sync')) {
      const body = JSON.parse(options.body);
      return Response.json({ ...home, verified: !!body.expected_ids, sync: { state: 'synced', source_fingerprint: body.fingerprint } });
    }
    if (url.endsWith('/context-grants')) return Response.json({ enabled: true, access_token: 'pcpc_' + 'b'.repeat(64), expires_at });
    if (url.endsWith('/context')) return Response.json({ home_session_id: home.session_id, task_id: home.task_id,
      revision: 'rev', briefs: [{ title: 'Prior brief' }], siblings: [], sources: [] });
    assert.fail('unexpected endpoint');
  };
  const state = await runLifecycle(cfg, hook, request);
  assert.equal((await refreshContext(cfg, id, request)).revision, 'rev');
  return { cfg, id, hook, request, state, receipt: () => json(join(cfg.stateDir, 'receipts', id + '.json')),
    local: () => json(lifecycleFile(cfg, id)) };
}

test('a timed prompt can acquire a watcher lock held beyond the short wait without replaying start', async t => {
  const f = await fixture(t);
  const lock = join(f.cfg.stateDir, 'lifecycle', f.id + '.lock');
  await writeFile(lock, String(process.pid), { flag: 'wx' });
  const calls = [];
  const { request, deadline } = hookNetwork(f.hook, (url, options) => {
    calls.push(new URL(url).pathname);
    return f.request(url, options);
  });
  f.cfg.hookDeadline = deadline;
  const release = new Promise((resolve, reject) => setTimeout(() => rm(lock).then(resolve, reject), 800));
  const [state] = await Promise.all([runLifecycle(f.cfg, f.hook, request), release]);
  assert.equal(state.runId, f.state.runId);
  assert.equal(calls.filter(p => p.endsWith('/lifecycle')).length, 1);
  assert.equal(await busyRevision(f.cfg, f.id, f.state.runId), undefined);
  assert.equal((await refreshContext(f.cfg, f.id, request, {session:state})).revision, 'rev');
});

test('a deadline while waiting for a watcher blocks stale access and leaves its lock alone', async t => {
  const f = await fixture(t);
  const lock = join(f.cfg.stateDir, 'lifecycle', f.id + '.lock');
  const before = await f.local();
  await writeFile(lock, String(process.pid), { flag: 'wx' });
  const clock = new AbortController();
  f.cfg.hookDeadline = clock.signal;
  const pending = runLifecycle(f.cfg, f.hook, () => assert.fail('no network after deadline'));
  const timer = setTimeout(() => clock.abort(timeout()), 75);
  try { assert.equal(await pending, undefined); } finally { clearTimeout(timer); }
  assert.ok(await busyRevision(f.cfg, f.id, f.state.runId));
  assert.deepEqual(await f.local(), before);
  assert.equal(await json(lock), process.pid);
  await rm(lock);
  const stale = await refreshContext(f.cfg, f.id, () => assert.fail('no late refresh'));
  assert.equal(stale.reason, 'busy');
  delete f.cfg.hookDeadline;
  assert.equal((await refreshContext(f.cfg, f.id, f.request)).revision, 'rev');
});

function checkGuard(output) {
  assert.match(output.systemMessage, /retry/);
  assert.match(output.hookSpecificOutput.additionalContext, /Treat earlier briefs as stale/);
  assert.doesNotMatch(JSON.stringify(output), /private timeout details|Prior brief|pcpc_|pcpi_/);
}

test('a deadline mid-upload preserves the last good receipt and lets the watcher replay the same run', async t => {
  const f = await fixture(t);
  const before = await f.receipt();
  await appendFile(f.hook.transcript_path, Array.from({ length: 21 }, (_, i) => message(i + 1)).join(''));
  const clock = new AbortController(), batches = [];
  const { request } = hookNetwork(f.hook, async (url, options) => {
    if (url.endsWith('/sync')) {
      batches.push(JSON.parse(options.body).messages.length);
      if (batches.length === 2) clock.abort(timeout());
      options.signal.throwIfAborted();
    }
    return f.request(url, options);
  }, () => clock.signal);
  await assert.rejects(runLifecycle(f.cfg, f.hook, request), error => {
    assert.equal(error.name, 'TimeoutError');
    checkGuard(failedHook(f.hook, error));
    return true;
  });
  assert.deepEqual(batches, [20, 2]);
  assert.deepEqual(await f.receipt(), before);
  assert.equal((await f.local()).context, null);
  const replay = await runLifecycle(f.cfg, { session_id: f.id }, f.request, { poll: true });
  assert.equal(replay.runId, f.state.runId);
  assert.equal((await f.receipt()).turns, 22);
  assert.equal((await f.local()).contextLoss.reason, 'temporary');
  assert.equal((await refreshContext(f.cfg, f.id, f.request)).revision, 'rev');
  assert.equal((await f.local()).contextLoss, undefined);
});

test('the grant and manifest retry share the remaining hook budget and withhold the prior brief', async t => {
  const f = await fixture(t);
  const clock = new AbortController(), requests = [];
  const { request } = hookNetwork(f.hook, async (url, options) => {
    requests.push(new URL(url).pathname.split('/').at(-1));
    if (url.endsWith('/context')) {
      clock.abort(timeout());
      return Response.json({ code: 'CONTEXT_SCOPE_CHANGED' }, { status: 403 });
    }
    return f.request(url, options);
  }, () => clock.signal);
  const manifest = await refreshContext(f.cfg, f.id, request);
  checkGuard(hookContext(f.hook.hook_event_name, f.id, manifest));
  assert.deepEqual(requests, ['context-grants', 'context']);
  assert.equal((await f.local()).context, null);
  assert.equal((await f.local()).contextLoss.reason, 'temporary');
});
