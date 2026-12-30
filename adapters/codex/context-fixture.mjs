import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './adapter-fixture.mjs';
import { atomic, json, load } from './lib/instance.mjs';
import { lifecycleFile } from './lib/lifecycle.mjs';
import { refreshContext, refreshHookContext, readBoundContext } from './lib/context.mjs';

const root = '/api/v1/agent/context';
const history = root + '/sources/ses_source/messages?after=0';
const write = (path, value) => atomic(path, JSON.stringify(value));

async function fixture(t, { bound = false } = {}) {
  const dir = await temporaryDirectory(t, 'pcp-context-');
  await mkdir(join(dir, 'lifecycle'));
  const id = randomUUID(), baseUrl = 'https://fixture.invalid';
  const configFile = join(dir, 'instance.json'), settingsFile = join(dir, 'settings.json');
  const settings = { device_id: 'device', instance_id: 'pin_one', config: { sync_enabled: true } };
  await write(configFile, { stateDir: dir, codexHome:dir, baseUrl, token: 'pcpi_' + 'a'.repeat(64) });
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
  if (bound) grant.binding = homeBinding(f);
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
  f.hook = options => refreshHookContext('UserPromptSubmit',cfg,id,request,options);
  f.hookText = async () => (await f.hook()).hookSpecificOutput.additionalContext;
  f.disableSync = () => write(settingsFile, { ...settings, config: { sync_enabled: false } });
  f.ruleRequest = reply => async (url, options) => {
    assert.equal(url, cfg.baseUrl + '/api/v1/plugin/rules');
    assert.equal(options.headers.authorization, 'Bearer ' + cfg.token);
    return Response.json(reply(JSON.parse(options.body)));
  };
  f.read = (path = history) => readBoundContext(cfg, id, path, request);
  f.local = () => json(file);
  return f;
}

function levelResponse(f) {
  return {...f.manifest, level:'L1', unchanged:false, rules_unchanged:false, revision:'1'.repeat(64),
    rules_revision:'2'.repeat(64), rules:{status:'ready',text:'Follow the published project guide.'},
    briefs:[{task_id:f.state.taskId,description:'Only the current task.'}],
    sources:[{id:'same_task_session',task_id:f.state.taskId,title:'Prior work'}],
    history:[{title:'Earlier name',description:'Previous description'}]};
}

function homeBinding(f) {
  return {home_session_id:f.state.remoteId,task_id:f.state.taskId,
    continuation:{source_id:f.state.resume.source,parent_id:f.state.resume.parent}};
}

export { root, history, write, fixture, levelResponse, homeBinding };
