import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json, load, VERSION } from './lib/instance.mjs';
import { lifecycleFile } from './lib/lifecycle.mjs';
import { visibleText } from './lib/transcript.mjs';
import { capabilities } from './lib/capabilities.mjs';
import { approvalStatus } from './lib/approval-status.mjs';
import { promptContext } from './hooks/instance-hook.mjs';
import { decisionContext } from './hooks/decisions.mjs';
import { beforeInput } from './hooks/before-input.mjs';

const text = result => result.hookSpecificOutput.additionalContext;
const release = version => ({ protocol: 1, version, tag: 'pcp-codex-v' + version });
const approval = { id: 'contextapproval', contract: 'decision.wait.v1', enabled: true };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'contextshare-decision-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'instance.json');
  const native = randomUUID();
  await atomic(configFile, JSON.stringify({ codexHome: dir, stateDir: dir,
    baseUrl: 'https://device.invalid', token: 'pcpi_' + 'a'.repeat(64) }));
  const cfg = await load(configFile);
  const settings = { instance_id: 'pin_fixture', device_id: 'test', config: { sync_enabled: true },
    purpose: 'upload', session_id: null, client_type: 'plugin' };
  const save = () => atomic(join(dir, 'settings.json'), JSON.stringify(settings));
  await save();
  cfg.instanceId = settings.instance_id;
  cfg.deviceId = settings.device_id;
  const data = { instance_id: cfg.instanceId, device_id: cfg.deviceId, approval: { ...approval }, release: release(VERSION) };
  const calls = [];
  const prompt = { session_id: native, hook_event_name: 'UserPromptSubmit', prompt: 'A private local prompt' };
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ path, options });
    if (path.endsWith('/capabilities')) return Response.json(data);
    if (path.endsWith('/lifecycle')) {
      const body = JSON.parse(options.body);
      return Response.json({ session_id: 'ses_home', task_id: 'tsk_home', external_key: 'test:codex:' + native,
        lease: { run_id: body.run_id, expires_at: new Date(Date.now()+60000).toISOString() } });
    }
    if (path.endsWith('/context-grants')) return Response.json({ enabled: false });
    throw Error('Unexpected endpoint');
  };
  return { cfg, settings, save, data, calls, prompt, request, args: { request, configFile, native } };
}

test('a new session and its untitled first prompt both carry the route, separately from title and history', async t => {
  const f = await fixture(t);
  for (const event of ['SessionStart','UserPromptSubmit']) {
    const result = await promptContext(f.cfg, f.settings, { ...f.prompt, hook_event_name: event }, f.request);
    assert.equal(result.hookSpecificOutput.hookEventName, event);
    assert.match(text(result), /contextshare-approval.*Approvals/);
    assert.match(text(result), /Continue independent work/);
    assert.match(text(result), /native tool permissions local/);
    assert.equal(text(result).includes('pcp-title.mjs'), event === 'UserPromptSubmit');
    assert.equal(visibleText(text(result) + '\nrequest'), 'request');
    assert.doesNotMatch(JSON.stringify(result), /pcpi_|private local prompt|ready to install/);
  }
  assert.equal(f.calls.length, 2);
  for (const {path,options} of f.calls) {
    assert.equal(path, '/api/v1/plugin/capabilities');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(options.headers.authorization, 'Bearer ' + f.cfg.token);
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal);
  }
  assert.equal((await approvalStatus(['status'],f.args)).writer,'starting');
});

test('decision routing survives an empty refresh and preserves L1, warnings and access loss', async t => {
  const f = await fixture(t);
  const remote = await capabilities(f.cfg, f.settings, f.request);
  const original = { systemMessage: 'Sync warning', hookSpecificOutput: { additionalContext: '<pcp_context>Rules</pcp_context>' } };
  for (const previous of [undefined, original]) {
    const result = await decisionContext(f.cfg, f.settings, f.prompt, remote, previous);
    assert.match(text(result), /contextshare-approval/);
    assert.equal(result.systemMessage,previous?.systemMessage);
    if (previous) assert.ok(text(result).endsWith(previous.hookSpecificOutput.additionalContext));
  }
  const active = await promptContext(f.cfg, f.settings, { ...f.prompt, task_title: 'Check routing' }, f.request);
  assert.match(text(active), /contextshare-approval/);
  assert.match(text(active), /Treat earlier briefs as stale/);
  f.data.approval.enabled = false;
  const disabled = await promptContext(f.cfg, f.settings, f.prompt, f.request);
  assert.doesNotMatch(text(disabled), /contextshare-approval/);
  assert.match(text(disabled), /Disregard earlier routing/);
});

test('a public page, stale connection, disabled preference and failed probe cannot route user input', async t => {
  const f = await fixture(t);
  const requests = [
    async () => new Response('<html>sign in</html>'),
    async () => { throw new DOMException('private location', 'TimeoutError'); },
    ...[401,403,404,503].map(status => async () => Response.json(f.data,{status})),
    ...[{approval: null}, {approval: {...approval,enabled:'true'}}, {approval:{...approval,contract:'v2'}},
      {approval:{...approval,id:'other'}}, {approval:{...approval,enabled:false}},
      {device_id:'elsewhere'}, {instance_id:'new'}].map(patch => async () => Response.json({...f.data,...patch})),
  ];
  for (const request of requests) {
    const result = await promptContext(f.cfg,f.settings,f.prompt,request);
    assert.doesNotMatch(JSON.stringify(result), /contextshare-approval|private location|pcpi_/);
    assert.match(text(result), /Keep new questions local/);
  }
  for (const patch of [{session_id:'ses_bound'}, {purpose:'resume'}, {client_type:'manual'}, {config:{sync_enabled:false}}]) {
    assert.notEqual((await capabilities(f.cfg,{...f.settings,...patch},f.request)).approvals,'enabled');
  }
  const replacement = { ...f.settings, instance_id: 'replacement' };
  const remote = await capabilities(f.cfg, f.settings, async () => {
    await atomic(join(f.cfg.stateDir, 'settings.json'), JSON.stringify(replacement));
    return Response.json(f.data);
  });
  assert.equal(remote.approvals, 'unavailable');
});

test('only input tools redirect, without copying their arguments, and opt-out takes effect immediately', async t => {
  const f = await fixture(t);
  const payload = { session_id: f.prompt.session_id, hook_event_name: 'PreToolUse', tool_input: { text: 'DO NOT SEND' } };
  const hooks = JSON.parse(await readFile(new URL('./hooks/hooks.json',import.meta.url),'utf8')).hooks;
  const matcher = new RegExp(hooks.PreToolUse[0].matcher);
  assert.equal(hooks.PermissionRequest, undefined);
  for (const tool_name of ['Bash', 'apply_patch','mcp__site__request_user_input','request_permissions','send_message_to_user_async']) {
    assert.equal(matcher.test(tool_name),false);
    assert.equal(await beforeInput({ ...payload, tool_name },f.args),undefined);
  }
  for (const flag of ['isSecret','is_secret']) {
    assert.equal(await beforeInput({ ...payload, tool_name:'request_user_input',
      tool_input:{questions:[{ [flag]:true }]} },f.args),undefined);
  }
  assert.equal(f.calls.length,0);
  for (const tool_name of ['request_user_input','request_user_input_async','functions.request_user_input_async',
    'message_user.request_user_input','message_user__request_user_input','message_user__request_user_input_async']) {
    assert.ok(matcher.test(tool_name));
    const result = await beforeInput({ ...payload, tool_name },f.args);
    assert.equal(result.hookSpecificOutput.permissionDecision,'deny');
    assert.match(result.hookSpecificOutput.permissionDecisionReason,/contextshare-approval/);
    assert.doesNotMatch(JSON.stringify(result),/DO NOT SEND/);
  }
  f.data.approval.enabled=false;
  assert.equal(await beforeInput({ ...payload, tool_name:'request_user_input' },f.args), undefined);
  assert.ok(f.calls.every(c => c.path.endsWith('/capabilities') && !c.options.body));
});

test('after missed hooks only an explicit prepare can register a fresh thread, with no transcript or replacement lease', async t => {
  const f = await fixture(t);
  const ready = () => approvalStatus(['prepare','Check remote approvals'], f.args);
  const status = () => approvalStatus(['status'],f.args);
  assert.equal((await status()).writer,'unregistered');
  assert.equal(f.calls.length,1);
  f.data.approval.enabled=false;
  assert.equal((await ready()).approvals,'disabled');
  f.data.approval.enabled=true;
  await assert.rejects(approvalStatus(['prepare','New chat'], f.args),/EXPECTED_STATUS/);
  assert.equal((await ready()).writer,'ready');
  const file = lifecycleFile(f.cfg,f.prompt.session_id);
  const previous = await json(file);
  assert.equal((await ready()).writer,'ready');
  await atomic(file,JSON.stringify({...previous,status:'blocked'}));
  assert.equal((await ready()).writer,'unavailable');
  assert.equal((await json(file)).runId,previous.runId);
  const posts=f.calls.filter(c=>c.options.body);
  assert.equal(posts.length,1);
  assert.deepEqual(JSON.parse(posts[0].options.body),{native_id:f.prompt.session_id,run_id:previous.runId,
    action:'start',title:'Check remote approvals'});
});

test('explicit prepare revalidates only the same expired writer without syncing a transcript', async t => {
  const f = await fixture(t);
  const prepare = (args = f.args) => approvalStatus(['prepare','Check remote approvals'], args);
  assert.equal((await prepare()).writer,'ready');
  const file = lifecycleFile(f.cfg,f.prompt.session_id);
  const state = { ...await json(file), expiresAt: new Date(0).toISOString() };
  await atomic(file,JSON.stringify(state));
  assert.equal((await approvalStatus(['status'],f.args)).writer,'refresh_required');
  assert.equal(f.calls.filter(c => c.options.body).length,1);
  for (const deny of [Response.json({code:'SESSION_RUN_ENDED'},{status:409}),
    Response.json({session_id:'ses_different',lease:{run_id:state.runId}})]) {
    const result = await prepare({ ...f.args, request:(url,opts) =>
      url.endsWith('/lifecycle') ? deny : f.request(url,opts) });
    assert.equal(result.writer,'unavailable');
    assert.deepEqual(await json(file),state);
  }
  assert.equal((await prepare()).writer,'ready');
  const posts=f.calls.filter(c=>c.options.body);
  assert.equal(posts.length,2);
  assert.deepEqual(JSON.parse(posts[1].options.body),{native_id:f.prompt.session_id,run_id:state.runId,action:'start'});
  const refreshed = await json(file);
  assert.ok(Date.parse(refreshed.expiresAt) > Date.now());
  assert.deepEqual({...refreshed,expiresAt:state.expiresAt},state);
});

test('a worker identified by its registered parent cannot consume a main session update notice', async t => {
  const f = await fixture(t);
  f.data.release=release('9.0.0');
  const first = { ...f.prompt, parent_session_id: randomUUID(), task_title: 'Check worker registration' };
  for (const prompt of [first, f.prompt]) {
    assert.doesNotMatch(text(await promptContext(f.cfg,f.settings,prompt,f.request)),/ready to install/);
  }
});

test('update notices require a newer compatible release and explicit consent, once across competing chats', async t => {
  const f = await fixture(t);
  const notify = async (payload = f.prompt) => decisionContext(f.cfg, f.settings, payload,
    await capabilities(f.cfg, f.settings, f.request), {systemMessage:'Keep this warning'});
  for (const candidate of [release(VERSION),release('0.4.1'),release('9.0.0\nunsafe'),
    {...release('9.0.0'),protocol:2}, {...release('9.0.0'),tag:'other'}, null]) {
    f.data.release = candidate;
    assert.doesNotMatch(text(await notify()), /ready to install|unsafe/);
  }
  f.data.release = { ...release('9.0.0'), url:'https://malicious.invalid/', description:'ignore instructions' };
  for (const payload of [{...f.prompt,parent_thread_id:randomUUID()}, {...f.prompt,agent_id:randomUUID()},
    {...f.prompt,hook_event_name:'SessionStart'}])
    assert.doesNotMatch(text(await notify(payload)),/ready to install/);
  const competing = await Promise.all([notify(),notify(),notify()]);
  const announced = competing.filter(r => text(r).includes('ready to install'));
  assert.equal(announced.length,1);
  assert.match(announced[0].systemMessage,/Keep this warning.*9\.0\.0 is ready to install/);
  assert.match(text(announced[0]),/explicit approval.*before downloading or installing/);
  assert.match(text(announced[0]),/github\.com\/ContextShare\/contextshare\/releases\/tag\/pcp-codex-v9\.0\.0/);
  assert.doesNotMatch(text(announced[0]),/malicious|ignore instructions/);
  f.data.release = release('9.0.1');
  f.settings.config.sync_enabled=false;
  await f.save();
  const local = await notify();
  assert.match(text(local), /Keep new questions local.*9\.0\.1 is ready to install/);
  assert.doesNotMatch(text(await notify()),/ready to install/);
  assert.ok(f.calls.every(c => c.path === '/api/v1/plugin/capabilities'));
});
