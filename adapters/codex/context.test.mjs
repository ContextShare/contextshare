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
import { contextQuery, hookContext, refreshContext, readBoundContext } from './lib/context.mjs';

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
    const reply = await f.intercept?.(path, options, new URL(url).searchParams);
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

test('manifest selections preserve order and exact names through a bound GET, without storing paths', async t => {
  const f = await fixture(t);
  const files = ['src/never opened/東京🎯.ts', 'README.md', 'docs/nonexistent#key&offset=99+%2f.md'];
  const args = [f.id,'--path',files[0],'--offset','50','--path='+files[1],'--path',files[2]];
  const {id,path} = contextQuery(args);
  assert.equal(id,f.id);
  assert.equal(contextQuery([id]).path,root);
  assert.equal(contextQuery([id,'--offset','50']).path,root+'?offset=50');
  assert.equal(contextQuery([id,'--search','a b']).path,root+'/search?q=a%20b');
  assert.equal(contextQuery([id,'ses_source','5','rev']).path,root+'/sources/ses_source/messages?after=5&snapshot=rev');
  const rules = {status:'ready',conditional:true,digest:'c'.repeat(64),text:'A current rule.',issues:[]};
  const requests = [];
  f.intercept = (route,options,params) => {
    if (!params.has('path')) return;
    assert.equal(route,root);
    assert.equal(options.method ?? 'GET','GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,'Bearer '+f.grant.access_token);
    requests.push([...params]);
    return Response.json({...f.manifest,rules});
  };
  assert.deepEqual((await f.read(path)).rules,rules);
  assert.deepEqual(requests,[[['offset','50'],...files.map(file=>['path',file])]]);
  assert.deepEqual(f.calls,['/api/v1/plugin/context-grants',root,root]);
  const state = JSON.stringify(await f.local());
  for (const name of files) assert.ok(!state.includes(name));
  assert.ok(!state.includes('path=') && !state.includes(rules.text));
  f.intercept = () => Response.json({}, {status:414});
  await assert.rejects(f.read(path),{status:414});
  assert.equal(JSON.stringify(await f.local()),state);
  f.intercept = () => Response.json({...f.manifest,task_id:'tsk_foreign',rules});
  await assert.rejects(f.read(path),/CONTEXT_NOT_ENABLED/);
  assert.equal((await f.local()).context,null);
});

test('only distinct, literal repository paths can accompany a manifest query', () => {
  const id = randomUUID();
  const invalid = args => assert.throws(()=>contextQuery([id,...args]),{message:'INVALID_CONTEXT_ARGS'});
  for (const file of ['', '.', '..', './a', '../a', 'a//b', 'a/.', 'a/../b', 'a/', '/tmp/a',
    'C:/repo', 'a\\b', 'a/**', 'a?.js', 'a[1]', '{x,y}', ' a', 'a ', 'a\nb', 'a\0b', 'a\u007fb',
    '\ud800', '\udfff', 'b'.repeat(513)]) invalid(['--path',file]);
  for (const args of [['--path'],['--path=a','--path','a'],['ses_source','--path','a'],
    ['--path','a','--search','q'],['--search=','--path','a']]) invalid(args);
  const names = Array.from({length:256},(_,i)=>['--path',i===0 ? 'x'.repeat(512) : 'f'+i]).flat();
  const query = new URL(contextQuery([id,...names]).path,'https://fixture.invalid').searchParams;
  assert.equal(query.getAll('path').length,256);
  invalid([...names,'--path','extra']);
});

test('invalid CLI file selections never echo option values, URLs or parser diagnostics', async t => {
  const f = await fixture(t);
  const cli = fileURLToPath(new URL('./bin/pcp-context.mjs',import.meta.url));
  const env = {PCP_INSTANCE_CONFIG:f.cfg.configFile,CODEX_THREAD_ID:f.id};
  for (const args of [['--path','../private-file'],['--path','--private-file'],
    ['--search','private-query','--path','private-file']]) {
    await assert.rejects(promisify(execFile)(process.execPath,[cli,f.id,...args],{env,timeout:5000}),error=>{
      assert.equal(error.code,1);
      assert.equal(error.stdout,'');
      assert.match(error.stderr,/arguments/);
      assert.doesNotMatch(error.stderr,/private-file|private-query|https:|pcpc_|pcpi_|ERR_PARSE_ARGS/);
      return true;
    });
  }
  assert.deepEqual(await f.local(),f.state);
});

test('the hook requests paths only when needed and uses the published brief exactly once', async t => {
  const f = await fixture(t);
  const hint = async () => (await f.hook()).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(await hint(),/--path/);
  f.manifest.rules = {status:'paths_required',text:null,digest:'e'.repeat(64),conditional:true,issues:[]};
  assert.match(await hint(),/--path REPO_RELATIVE_FILE/);
  f.manifest.rules.status = 'blocked';
  assert.match(await hint(),/Conditional Rules are blocked/);
  f.manifest.rules.status = 'ready';
  f.manifest.rules.text = 'Preserve this synthetic rule.';
  f.manifest.briefs[0].owner_rules = f.manifest.rules.text;
  const delivered = await hint();
  assert.doesNotMatch(delivered,/--path/);
  assert.equal(delivered.split(f.manifest.rules.text).length,2);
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
