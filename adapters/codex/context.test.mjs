import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json, load } from './lib/instance.mjs';
import { lifecycleFile } from './lib/lifecycle.mjs';
import { hookContext, refreshContext, readBoundContext } from './lib/context.mjs';

const root = '/api/v1/agent/context';
const history = root + '/sources/ses_source/messages?after=0';
const write = (path, value) => atomic(path, JSON.stringify(value));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pcp-context-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'lifecycle'));
  const id = randomUUID(), baseUrl = 'https://fixture.invalid';
  const configFile = join(dir, 'instance.json'), settingsFile = join(dir, 'settings.json');
  const settings = { device_id: 'device', instance_id: 'pin_one', config: { sync_enabled: true } };
  await write(configFile, { stateDir: dir, baseUrl, token: 'pcpi_' + 'a'.repeat(64) });
  await write(settingsFile, settings);
  const cfg = { ...await load(configFile), instanceId: settings.instance_id, deviceId: settings.device_id };
  const file = lifecycleFile(cfg, id);
  const state = { status: 'active', instanceId: cfg.instanceId, baseUrl, runId: randomUUID(),
    externalKey: 'device:codex:' + id, taskId: 'tsk_home', remoteId: 'ses_home',
    resume: { source: 'ses_source', parent: 'tsk_parent', revision: 'one' } };
  await write(file, state);
  const grant = { enabled: true, access_token: 'pcpc_' + 'b'.repeat(64),
    expires_at: new Date(Date.now() + 600000).toISOString() };
  const manifest = { home_session_id: state.remoteId, task_id: state.taskId, revision: 'one',
    briefs: [{ title: 'Current brief' }], siblings: [], sources: [],
    continuation: { source_id: 'ses_source', parent_id: 'tsk_parent', revision: 'one', state: 'synced' } };
  const f = { cfg, id, file, settingsFile, settings, state, grant, manifest, calls: [] };
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    f.calls.push(path);
    const reply = await f.intercept?.(path, options);
    if (reply) return reply;
    if (path.endsWith('/context-grants')) return Response.json(grant);
    if (path === root) return Response.json(manifest);
    return Response.json({ messages: [{ content: 'Synthetic source' }] });
  };
  f.refresh = options => refreshContext(cfg, id, request, options);
  f.hook = async () => hookContext('UserPromptSubmit', id, await f.refresh());
  f.read = (path = history) => readBoundContext(cfg, id, path, request);
  f.local = () => json(file);
  return f;
}

function withheld(output) {
  assert.match(output.hookSpecificOutput.additionalContext, /Do not use inherited goals or read history/);
  assert.doesNotMatch(JSON.stringify(output), /Current brief|pcpc_|pcp-context\.mjs/);
}

test('resume metadata alone never raises a disabled-scope alert, and every blocked prompt stays restricted', async t => {
  const f = await fixture(t);
  f.grant.enabled = false;
  for (let i = 0; i < 3; i++) {
    const output = await f.hook();
    withheld(output);
    assert.equal(output.systemMessage, undefined);
    await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  }
  assert.deepEqual(f.calls, Array(3).fill('/api/v1/plugin/context-grants'));
  assert.deepEqual((await f.local()).resume, f.state.resume);
});

test('loss alerts once, a CLI probe cannot dismiss it, and only a valid bound refresh resets the alert', async t => {
  const f = await fixture(t);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  f.grant.enabled = false;
  assert.equal((await f.refresh({ notify: false })).announce, false);
  const first = await f.hook();
  withheld(first);
  assert.match(first.systemMessage, /disabled/);
  assert.equal((await f.hook()).systemMessage, undefined);
  assert.equal((await f.local()).context, null);
  f.grant.enabled = true;
  for (const changed of [
    { home_session_id: 'ses_other' }, { task_id: 'tsk_other' }, { continuation: null },
    { continuation: { ...f.manifest.continuation, source_id: 'ses_other' } },
    { continuation: { ...f.manifest.continuation, parent_id: 'tsk_other' } },
  ]) {
    f.intercept = path => path === root ? Response.json({ ...f.manifest, ...changed }) : undefined;
    const result = await f.hook();
    withheld(result);
    assert.equal(result.systemMessage, undefined);
    assert.equal((await f.local()).context, null);
  }
  f.intercept = undefined;
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  assert.equal((await f.local()).contextLoss, undefined);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  const before = f.calls.length;
  const loss = hookContext('UserPromptSubmit', f.id, await f.refresh({ disabled: true }));
  assert.match(loss.systemMessage, /disabled/);
  assert.equal(f.calls.length, before);
  assert.equal((await f.local()).context, null);
});

test('service failures and denials clear stale access and report their different causes once', async t => {
  for (const status of [0, 429, 503, 401, 403]) {
    const f = await fixture(t);
    await f.hook();
    let cleared = false;
    f.intercept = async path => {
      if (path.endsWith('/context-grants')) {
        cleared = (await f.local()).context === null;
        if (status === 0) throw new TypeError('Offline');
        if (status === 429) return Response.json({}, { status });
      }
      if (path === root) return Response.json({}, { status });
    };
    const first = await f.hook();
    assert.equal(cleared, true);
    withheld(first);
    assert.match(first.systemMessage, [401, 403].includes(status) ? /authorize/ : /retry/);
    assert.equal((await f.hook()).systemMessage, undefined);
    assert.equal((await f.local()).context, null);
    f.intercept = undefined;
    assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  }
});

test('a CLI snapshot reuses only a matching active grant and cannot fall back after a denial', async t => {
  const f = await fixture(t);
  await f.hook();
  f.calls.length = 0;
  assert.equal((await f.read()).messages.length, 1);
  assert.deepEqual(f.calls, ['/api/v1/agent/context/sources/ses_source/messages']);
  f.intercept = () => Response.json({}, { status: 403 });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.equal((await f.local()).context, null);
  const before = f.calls.length;
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.equal(f.calls.length, before);
  assert.match((await f.hook()).systemMessage, /authorize/);
  f.intercept = undefined;
  await f.hook();
  await write(f.file, { ...await f.local(), runId: randomUUID() });
  f.calls.length = 0;
  await f.read();
  assert.equal(f.calls[0], '/api/v1/plugin/context-grants');
});

test('changed settings, a busy lock and replacement runs cannot leak or overwrite the original context', async t => {
  const f = await fixture(t);
  await f.hook();
  f.calls.length = 0;
  const lock = f.file.replace(/\.json$/, '.lock');
  await atomic(lock, String(process.pid));
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  await rm(lock);
  await write(f.settingsFile, { ...f.settings, instance_id: 'pin_other' });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.deepEqual(f.calls, []);
  await write(f.settingsFile, f.settings);
  const replacement = { ...f.state, runId: randomUUID(), taskId: 'tsk_new' };
  f.intercept = async path => {
    if (path === root) await write(f.file, replacement);
  };
  withheld(await f.hook());
  assert.deepEqual(await f.local(), replacement);
});

test('disabled sync, expired grants and a mismatched device never read a manifest or history', async t => {
  const f = await fixture(t);
  await write(f.settingsFile, { ...f.settings, config: { sync_enabled: false } });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  await write(f.settingsFile, f.settings);
  f.grant.expires_at = new Date(0).toISOString();
  withheld(await f.hook());
  await write(f.file, { ...f.state, externalKey: 'other:codex:' + f.id });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.deepEqual(f.calls, ['/api/v1/plugin/context-grants']);
});

test('the context CLI refuses a foreign thread or disabled sync even with a fresh cache', async t => {
  const f = await fixture(t);
  await f.hook();
  const cli = fileURLToPath(new URL('./bin/pcp-context.mjs', import.meta.url));
  for (const native of [randomUUID(), f.id]) {
    if (native === f.id) await write(f.settingsFile, { ...f.settings, config: { sync_enabled: false } });
    const env = { PCP_INSTANCE_CONFIG: f.cfg.configFile, CODEX_THREAD_ID: native };
    await assert.rejects(promisify(execFile)(process.execPath, [cli, f.id], { env, timeout: 5000 }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /could not verify access/);
      assert.doesNotMatch(error.stderr, /Current brief|pcpc_|pcpi_/);
      return true;
    });
  }
});

test('an unconfirmed source remains marked for the agent without repeating the same visible notice', async t => {
  const f = await fixture(t);
  f.manifest.continuation.state = 'queued';
  assert.match((await f.hook()).systemMessage, /unconfirmed/);
  const repeated = await f.hook();
  assert.equal(repeated.systemMessage, undefined);
  assert.match(repeated.hookSpecificOutput.additionalContext, /unconfirmed/);
  f.manifest.continuation.state = 'synced';
  await f.hook();
  f.manifest.continuation.state = 'queued';
  assert.match((await f.hook()).systemMessage, /unconfirmed/);
});
