#!/usr/bin/env node
import { load, json } from '../lib/instance.mjs';
import { join } from 'node:path';
import { contextQuery, readBoundContext } from '../lib/context.mjs';
try {
  const {id,path} = contextQuery(process.argv.slice(2));
  if(!id || (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID.toLowerCase() !== id.toLowerCase()))throw Error('INVALID_SESSION_ID');
  const cfg=await load();
  const settings=await json(join(cfg.stateDir,'settings.json'),null);
  cfg.instanceId=settings?.instance_id;cfg.deviceId=settings?.device_id;
  if(settings?.config?.sync_enabled !== true) throw Error('SYNC_DISABLED');
  const result = await readBoundContext(cfg, id, path);
  console.log(JSON.stringify(result));
}catch(error){
  console.error(error.message === 'INVALID_CONTEXT_ARGS' || [400,413,414,431].includes(error.status)
    ? 'Unable to read task context: PCP context CLI / arguments - check the cursor and options. Use --path only with a manifest, once per distinct repository-relative file. Shorten the selection if the request is too large.'
    : error.status===404
    ? 'Unable to read this source. Check the task or session ID and current permissions.'
    : error.message === 'CONTEXT_TEMPORARY'
    ? 'Unable to read task context: PCP context CLI / refresh - the writer is busy or the service is temporarily unavailable. Retry on the next prompt.'
    : 'Unable to read task context: PCP context CLI / authorization - the current session could not verify access. Refresh on the next prompt.');
  process.exitCode=1;
}
