import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertFields, temporaryDirectory, testWith } from './adapter-fixture.mjs';
import { atomic, json, load, VERSION } from './lib/instance.mjs';
import { lifecycleFile, runLifecycle } from './lib/lifecycle.mjs';
import { visibleText } from './lib/transcript.mjs';
import { capabilities } from './lib/capabilities.mjs';
import { approvalStatus } from './lib/approval-status.mjs';
import { readBoundContext, writerCommand } from './lib/context.mjs';
import { promptContext } from './hooks/instance-hook.mjs';
import { decisionContext } from './hooks/decisions.mjs';
import { beforeInput } from './hooks/before-input.mjs';

const text = result => result.hookSpecificOutput.additionalContext;
const release = version => ({ protocol: 1, version, tag: 'pcp-codex-v' + version });
const approval = { id: 'contextapproval', contract: 'decision.wait.v1', enabled: true };

async function fixture(t) {
  const dir = await temporaryDirectory(t, 'contextshare-decision-');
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

const decisionTest = testWith(fixture);

decisionTest('a new session and its untitled first prompt both carry the route, separately from title and history', async f => {
  for (const event of ['SessionStart','UserPromptSubmit']) {
    const result = await promptContext(f.cfg, f.settings, { ...f.prompt, hook_event_name: event }, f.request);
    assert.equal(result.hookSpecificOutput.hookEventName, event);
    assert.match(text(result), /contextshare-approval.*Approvals/);
    assert.match(text(result), /Continue independent work/);
    assert.match(text(result), /native tool permissions local/);
    assert.match(text(result), /Discard earlier PCP Rules/);
    assert.match(text(result), event === 'SessionStart' ? /first prompt.*registration/ : /Check the returned L1 Rules/);
    assert.equal(text(result).includes('pcp-title.mjs'), event === 'UserPromptSubmit');
    assert.equal(visibleText(text(result) + '\nrequest'), 'request');
    assert.doesNotMatch(JSON.stringify(result), /pcpi_|private local prompt|ready to install/);
  }
  assert.equal(f.calls.length, 2);
  for (const {path,options} of f.calls) {
    assert.equal(path, '/api/v1/plugin/capabilities');
    assertFields(options, { method: 'GET', body: undefined });
    assert.equal(options.headers.authorization, 'Bearer ' + f.cfg.token);
    assertFields(options, { redirect: 'error', cache: 'no-store' });
    assert.ok(options.signal);
  }
  assert.equal((await approvalStatus(['status'],f.args)).writer,'starting');
});

decisionTest('decision routing survives an empty refresh and preserves L1, warnings and access loss', async f => {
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

decisionTest('a public page, stale connection, disabled preference and failed probe cannot route user input', async f => {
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

decisionTest('only input tools redirect, without copying their arguments, and opt-out takes effect immediately', async f => {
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

decisionTest('after missed hooks only an explicit prepare can register a fresh thread, with no transcript or replacement lease', async f => {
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

decisionTest('explicit prepare revalidates only the same expired writer without syncing a transcript', async f => {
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

decisionTest('a ready approval writer still needs a new grant and full L1 after a temporary context failure',async f=>{
  const prepare=()=>approvalStatus(['prepare','Check remote approvals'],f.args);
  const native=f.args.native,file=lifecycleFile(f.cfg,native);
  const read=request=>readBoundContext(f.cfg,native,'/api/v1/agent/context?level=L1',request);
  assert.equal((await prepare()).writer,'ready');
  await assert.rejects(read(async()=>Response.json({},{status:503})),/CONTEXT_TEMPORARY/);
  const lost=await json(file);
  assert.equal(lost.contextLoss.reason,'temporary');
  await atomic(file,JSON.stringify({...lost,expiresAt:new Date(0).toISOString()}));
  assert.equal((await prepare()).writer,'ready');
  assert.deepEqual((await json(file)).contextLoss,lost.contextLoss);
  const binding={home_session_id:lost.remoteId,task_id:lost.taskId};
  const response={...binding,level:'L1',revision:'1'.repeat(64),rules_revision:'2'.repeat(64),
    unchanged:false,rules_unchanged:false,rules:null,briefs:[],sources:[],siblings:[]};
  const calls=[];
  const restored=await read(async(url,options)=>{
    calls.push(new URL(url).pathname);
    if (url.endsWith('/context-grants')) {
      assert.deepEqual(JSON.parse(options.body),{native_id:native,run_id:lost.runId});
      return Response.json({enabled:true,binding,access_token:'pcpc_'+'e'.repeat(64),
        expires_at:new Date(Date.now()+60000).toISOString()});
    }
    return Response.json(response);
  });
  assert.deepEqual(calls,['/api/v1/plugin/context-grants','/api/v1/agent/context']);
  assert.deepEqual(restored,response);
  assert.equal((await json(file)).contextLoss,undefined);
});

decisionTest('a worker identified by its registered parent cannot consume a main session update notice', async f => {
  f.data.release=release('9.0.0');
  const first = { ...f.prompt, parent_session_id: randomUUID(), task_title: 'Check worker registration' };
  for (const prompt of [first, f.prompt]) {
    assert.doesNotMatch(text(await promptContext(f.cfg,f.settings,prompt,f.request)),/ready to install/);
  }
});

test('title and L1 commands quote plugin paths for PowerShell and POSIX shells', () => {
  const id = randomUUID();
  for (const cli of ['pcp-title.mjs', 'pcp-context.mjs']) {
    assert.equal(writerCommand("C:\\Owner's Plugins\\bin\\" + cli, id, 'win32'),
      `node 'C:\\Owner''s Plugins\\bin\\${cli}' '${id}'`);
    assert.equal(writerCommand("/Owner's Plugins/bin/" + cli, id, 'linux'),
      `node '/Owner'\\''s Plugins/bin/${cli}' '${id}'`);
  }
});

decisionTest('a late parent binds only the waiting child and loads fresh Rules under its own writer', async f => {
  const id = f.prompt.session_id, parent = randomUUID();
  const command = name => writerCommand(fileURLToPath(new URL(`./bin/pcp-${name}.mjs`, import.meta.url)), id);
  const hook = payload => promptContext(f.cfg, f.settings, { session_id:id, ...payload }, request);
  const requests = [], grants = [];
  const binding = {home_session_id:'ses_home',task_id:'tsk_home'};
  const request = async (url, options) => {
    if (url.endsWith('/context-grants')) {
      grants.push(JSON.parse(options.body));
      return Response.json({enabled:true,binding,access_token:'pcpc_'+'c'.repeat(64),
        expires_at:new Date(Date.now()+600_000).toISOString()});
    }
    if (!url.endsWith('/context')) return f.request(url, options);
    requests.push(options.headers);
    return Response.json({...binding,level:'L1',revision:'1'.repeat(64),rules_revision:'2'.repeat(64),
      unchanged:false,rules_unchanged:false,rules:{status:'ready',text:'Verified child action'},
      briefs:[],sources:[],siblings:[]});
  };
  f.data.release=release('9.0.0');
  const pending = await hook({hook_event_name:'SessionStart',source:'subagent'});
  const file = lifecycleFile(f.cfg,id), waiting = await json(file);
  assert.equal(waiting.status,'starting');
  const next = await hook(f.prompt);
  for (const output of [pending,next]) {
    assert.match(text(output), /Discard earlier PCP Rules.*verified parent.*own writer/);
    assert.doesNotMatch(text(output), /pcp-title\.mjs|ready to install|Verified child action/);
  }
  assert.ok((await runLifecycle(f.cfg,{session_id:id},request,{poll:true})).needsParent);
  assert.ok(f.calls.every(c=>c.path.endsWith('/capabilities')));
  assert.equal(grants.length,0);
  const named = await hook({...f.prompt,parent_thread_id:parent});
  assert.ok(text(named).includes(command('title')));
  assert.ok(f.calls.every(c=>c.path.endsWith('/capabilities')));
  const active = await hook({...f.prompt,task_title:'Review the child assignment'});
  assert.ok(text(active).includes(command('context')));
  assert.match(text(active), /Verified child action/);
  const starts = f.calls.filter(c=>c.path.endsWith('/lifecycle')).map(c=>JSON.parse(c.options.body));
  assert.equal(starts.length,1);
  assertFields(starts[0],{native_id:id,parent_native_id:parent,run_id:waiting.runId,title:'Review the child assignment'});
  assert.deepEqual(grants,[{native_id:id,run_id:waiting.runId}]);
  assert.equal(requests.length,1);
  assertFields(requests[0],{'x-pcp-context-level':'L1','x-pcp-l1-revision':undefined,'x-pcp-rules-revision':undefined});
  const conflict = await hook({...f.prompt,parent_thread_id:randomUUID()});
  assert.match(text(conflict), /Discard earlier PCP Rules.*fresh child/);
  assert.doesNotMatch(text(conflict), /Verified child action/);
  assert.equal(requests.length,1);
  assert.equal(f.calls.filter(c=>c.path.endsWith('/lifecycle')).length,1);
  assertFields(await json(file),{parentNativeId:parent,runId:waiting.runId,context:null});
});

decisionTest('missing or inconsistent parent hints cannot register a named worker as a root', async f => {
  const id = f.prompt.session_id;
  for (const hints of [{agent_type:'reviewer'},{agent_id:randomUUID()},{parent_thread_id:id.toUpperCase()},
    {parent_session_id:'invalid'},{parent_thread_id:randomUUID(),parent_session_id:randomUUID()}]) {
    const result = await promptContext(f.cfg,f.settings,{...f.prompt,task_title:'Review child changes',...hints},f.request);
    assert.match(text(result), /Discard earlier PCP Rules.*verified parent/);
    assert.doesNotMatch(text(result), /pcp-title\.mjs|Review child changes/);
  }
  assert.ok(f.calls.every(c=>c.path.endsWith('/capabilities')));
});

decisionTest('an existing conversation never changes parent on a late delegation signal', async f => {
  const run = patch => promptContext(f.cfg,f.settings,{...f.prompt,...patch},f.request);
  await run({task_title:'Review an existing conversation'});
  const file=lifecycleFile(f.cfg,f.prompt.session_id), bound=await json(file);
  f.calls.length=0;
  assert.match(text(await run({parent_thread_id:randomUUID()})),/Discard earlier PCP Rules.*fresh child/);
  assert.ok(f.calls.every(c=>c.path.endsWith('/capabilities')));
  assertFields(await json(file),{parentNativeId:undefined,remoteId:bound.remoteId,taskId:bound.taskId,runId:bound.runId});
});

decisionTest('a named parent cannot supply a child title or a replacement writer lease', async f => {
  const id=f.prompt.session_id, parent=randomUUID();
  const start={hook_event_name:'SessionStart',session_id:id,source:'subagent',parent_thread_id:parent};
  const pending=await promptContext(f.cfg,f.settings,start,f.request);
  assert.match(text(pending),/Discard earlier PCP Rules.*concrete assignment.*pcp-title\.mjs/);
  assert.ok(f.calls.every(c=>c.path.endsWith('/capabilities')));
  const file=lifecycleFile(f.cfg,id), waiting=await json(file);
  assertFields(waiting,{status:'starting',parentNativeId:parent,taskTitle:undefined});
  const output=await promptContext(f.cfg,f.settings,{...f.prompt,task_title:'Review child output'},async (url,options)=>{
    const response=await f.request(url,options);
    if (!url.endsWith('/lifecycle')) return response;
    const body=await response.json();
    body.lease.run_id=randomUUID();
    return Response.json(body);
  });
  assert.match(text(output),/Discard earlier PCP Rules/);
  assert.ok(!f.calls.some(c=>c.path.endsWith('/context-grants')));
  assertFields(await json(file),{status:'starting',runId:waiting.runId,remoteId:undefined});
});

decisionTest('delegated startup rejects unbound and foreign grants before reading any actions', async f => {
  const parent = randomUUID();
  const hook = {...f.prompt,task_title:'Review the task',source:{subagent:{thread_spawn:{parent_thread_id:parent}}}};
  for (const binding of [undefined,{home_session_id:'ses_foreign',task_id:'tsk_home'}]) {
    const requested=[];
    const result=await promptContext(f.cfg,f.settings,hook,async (url, options)=>{
      requested.push(new URL(url).pathname.split('/').at(-1));
      if (!url.endsWith('/context-grants')) return f.request(url,options);
      return Response.json({enabled:true,binding,access_token:'pcpc_'+'d'.repeat(64),
        expires_at:new Date(Date.now()+600_000).toISOString()});
    });
    assert.match(text(result),/Discard earlier PCP Rules/);
    assert.doesNotMatch(text(result),/ses_foreign|pcpc_/);
    assert.ok(requested.includes('context-grants'));
    assert.ok(!requested.includes('context'));
    assertFields(await json(lifecycleFile(f.cfg,f.prompt.session_id)),{parentNativeId:parent,context:null});
  }
});

for (const delegated of [false, true]) {
  const kind = delegated ? 'delegated' : 'fresh';
  decisionTest(kind+' sessions fetch remote Rules, replace revisions and reload on resume', async f => {
    const start = { session_id:f.prompt.session_id, hook_event_name:'SessionStart',
      ...(delegated ? {parent_thread_id:randomUUID()} : {task_title:'Review the project'}) };
    const binding = {home_session_id:'ses_home',task_id:'tsk_home'};
    const reads = [], grants = [];
    const revision = '1'.repeat(64);
    let rulesRevision = '2'.repeat(64), rules = {status:'ready',text:'Initial project rule'};
    const request = async (url, options) => {
      if (url.endsWith('/context-grants')) {
        grants.push(JSON.parse(options.body));
        return Response.json({enabled:true,binding,access_token:'pcpc_'+'b'.repeat(64),
          expires_at:new Date(Date.now()+600_000).toISOString()});
      }
      if (!url.endsWith('/context')) return f.request(url,options);
      const h=options.headers;
      reads.push([h['x-pcp-context-level'],h['x-pcp-l1-revision'],h['x-pcp-rules-revision'],options.cache]);
      const unchanged=h['x-pcp-l1-revision']===revision;
      const same=h['x-pcp-rules-revision']===rulesRevision;
      return Response.json({...binding,level:'L1',revision,unchanged,rules_revision:rulesRevision,
        rules_unchanged:same,rules:same ? undefined : rules,siblings:[],sources:[],
        briefs:unchanged ? [] : [{task_id:binding.task_id,title:'Synthetic brief'}]});
    };
    const run = (payload=f.prompt) => promptContext(f.cfg,f.settings,payload,request);
    const first = await run(start);
    assert.match(text(first), /Initial project rule/);
    assert.equal(first.systemMessage,undefined);
    const registration = JSON.parse(f.calls.find(call=>call.path.endsWith('/lifecycle')).options.body);
    assert.equal(registration.parent_native_id,start.parent_thread_id);
    assert.deepEqual(grants,[{native_id:start.session_id,run_id:registration.run_id}]);
    assert.doesNotMatch(text(await run()), /Initial project rule|Synthetic brief/);
    rulesRevision='3'.repeat(64);
    rules={status:'ready',text:'Revised project rule'};
    const edit=await run();
    assert.match(text(edit), /Discard earlier PCP Rules[\s\S]*Revised project rule/);
    assert.doesNotMatch(text(edit), /Initial project rule|Synthetic brief/);
    assert.equal(edit.systemMessage,undefined);
    const resumed=await run({...start,source:'resume'});
    assert.match(text(resumed), /Revised project rule/);
    assert.match(text(resumed), /Synthetic brief/);
    rulesRevision='4'.repeat(64);
    rules=null;
    const withdrawn=await run();
    assert.match(text(withdrawn), /No active project Rules/);
    assert.equal(withdrawn.systemMessage,undefined);
    assert.deepEqual(reads,[
      ['L1',undefined,undefined,'no-store'],
      ['L1',revision,'2'.repeat(64),'no-store'],
      ['L1',revision,'2'.repeat(64),'no-store'],
      ['L1',undefined,undefined,'no-store'],
      ['L1',revision,'3'.repeat(64),'no-store'],
    ]);
  });
}

decisionTest('update notices require a newer compatible release and explicit consent, once across competing chats', async f => {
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
