import { join } from 'node:path';
import { approvalBinding } from './approval.mjs';
import { requireValue, uuid } from './approval-input.mjs';
import { capabilities } from './capabilities.mjs';
import { defaultConfig, json, load, VERSION } from './instance.mjs';
import { lifecycleFile, runLifecycle } from './lifecycle.mjs';
import { taskTitle } from './task-title.mjs';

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
  const ready = bound?.instance_id === settings.instance_id && bound.device_id === settings.device_id;
  return { ...result, writer: ready ? 'ready' : 'unavailable' };
}
