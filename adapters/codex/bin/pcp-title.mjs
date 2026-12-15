#!/usr/bin/env node
import { join } from 'node:path';
import { json, load } from '../lib/instance.mjs';
import { lifecycleFile, runLifecycle } from '../lib/lifecycle.mjs';
import { taskTitle } from '../lib/task-title.mjs';
import { hookContext, refreshContext } from '../lib/context.mjs';

try {
  const [id, value] = process.argv.slice(2);
  const title = taskTitle(value);
  if (!title || !/^[a-f0-9-]{36}$/i.test(id) || (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID !== id)) throw Error();
  const cfg = await load();
  const settings = await json(join(cfg.stateDir, 'settings.json'));
  const pending = await json(lifecycleFile(cfg, id));
  if (!settings.config.sync_enabled || pending.instanceId !== settings.instance_id || pending.baseUrl !== cfg.baseUrl || pending.status !== 'starting') throw Error();
  cfg.instanceId = settings.instance_id;
  cfg.deviceId = settings.device_id;
  const state = await runLifecycle(cfg, { session_id:id, hook_event_name:'UserPromptSubmit', task_title:title });
  if (!state?.taskId || state.needsTitle) throw Error();
  console.log(`Registered PCP task ${state.taskId}`);
  try {
    const context=hookContext('UserPromptSubmit',id,await refreshContext(cfg,id,fetch,{notify:false}));
    if(context)console.log(context.hookSpecificOutput.additionalContext);
  }catch{console.error('Unable to refresh shared goals: PCP context / grant unavailable. Retry on the next prompt.');}
} catch {
  console.error('Unable to name task: PCP registration / expected a pending thread, descriptive title and enabled sync.');
  process.exitCode=1;
}
