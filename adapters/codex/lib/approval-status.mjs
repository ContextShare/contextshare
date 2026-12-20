import { join } from 'node:path';
import { approvalBinding } from './approval.mjs';
import { requireValue, uuid } from './approval-input.mjs';
import { capabilities } from './capabilities.mjs';
import { atomic, call, defaultConfig, json, load, VERSION } from './instance.mjs';
import { lifecycleFile, runLifecycle, withLifecycleLock } from './lifecycle.mjs';
import { taskTitle } from './task-title.mjs';

// A hookless registration has no transcript to poll. Only an explicit
// prepare can ask the server to validate the same run again. A superseded
// or ended run is fenced by the server. Never issue a different run ID.
async function refreshWriter(cfg, native, bound, request) {
  return withLifecycleLock(cfg, native, true, async () => {
    const file = lifecycleFile(cfg, native);
    const state = await json(file);
    async function unchanged() {
      const latest = await load(cfg.configFile);
      if (latest.token !== cfg.token || latest.baseUrl !== cfg.baseUrl || latest.stateDir !== cfg.stateDir) return false;
      const active = await approvalBinding(latest, native);
      return JSON.stringify(bound) === JSON.stringify(active);
    }
    if (!await unchanged()) return false;
    if (Date.parse(state.expiresAt) > Date.now()) return true;
    const result = await call(cfg, 'lifecycle', { action: 'start', native_id: bound.native_id,
      run_id: bound.run_id }, request, 5000);
    if (result.session_id !== bound.session_id || result.task_id !== bound.task_id ||
        result.external_key !== bound.external_key || result.lease?.run_id !== bound.run_id ||
        !(Date.parse(result.lease.expires_at) > Date.now()) || !await unchanged()) return false;
    await atomic(file, JSON.stringify({ ...state, expiresAt: result.lease.expires_at }));
    return true;
  });
}

// The read-only check works even when Codex has not run a startup hook.
// An explicit prepare can start only the requesting native thread, without
// searching for, reading or sending a transcript. The waiter stays lease-only.
export async function approvalStatus(args, { native = process.env.CODEX_THREAD_ID,
  configFile = defaultConfig, request = fetch } = {}) {
  const prepare = args[0] === 'prepare';
  const title = prepare && taskTitle(args[1]);
  requireValue(prepare ? args.length === 2 && title : args.length === 1 && args[0] === 'status',
    'EXPECTED_STATUS_OR_PREPARE_WITH_TITLE');
  const cfg = await load(configFile);
  const settings = await json(join(cfg.stateDir, 'settings.json'), null);
  const remote = await capabilities(cfg, settings, request);
  const result = { event: 'availability', installed: VERSION, ...remote };
  if (remote.approvals !== 'enabled') return result;
  if (!uuid(native)) return { ...result, writer: 'unavailable' };
  const file = lifecycleFile(cfg, native);
  let state = await json(file, null);
  if (!state && prepare) {
    cfg.instanceId = settings.instance_id;
    cfg.deviceId = settings.device_id;
    state = await runLifecycle(cfg, { session_id: native, hook_event_name: 'SessionStart', task_title: title },
      request, { firstRegistration: true });
  }
  if (!state) return { ...result, writer: 'unregistered' };
  if (state.status === 'starting' && state.instanceId === settings.instance_id && state.baseUrl === cfg.baseUrl)
    return { ...result, writer: 'starting' };
  const bound = await approvalBinding(cfg, native).catch(() => null);
  if (!bound || bound.instance_id !== settings.instance_id || bound.device_id !== settings.device_id)
    return { ...result, writer: 'unavailable' };
  if (!(Date.parse(state.expiresAt) > Date.now())) {
    if (!prepare) return { ...result, writer: 'refresh_required' };
    if (!await refreshWriter(cfg, native, bound, request).catch(() => false))
      return { ...result, writer: 'unavailable' };
  }
  return { ...result, writer: 'ready' };
}
