#!/usr/bin/env node
import { load, json } from '../lib/instance.mjs';
import { join } from 'node:path';
import { readBoundContext } from '../lib/context.mjs';
import { parseArgs } from 'node:util';
const {positionals,values}=parseArgs({allowPositionals:true,options:{offset:{type:'string'},search:{type:'string'}}});
const [id,source,after='0',snapshot]=positionals;
try {
  if(!id || (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID.toLowerCase() !== id.toLowerCase()))throw Error('INVALID_SESSION_ID');
  const cfg=await load();
  const settings=await json(join(cfg.stateDir,'settings.json'),null);
  cfg.instanceId=settings?.instance_id;cfg.deviceId=settings?.device_id;
  if(settings?.config?.sync_enabled !== true) throw Error('SYNC_DISABLED');
  const root = '/api/v1/agent/context';
  const path = values.search ? root + '/search?q=' + encodeURIComponent(values.search)
    : source ? `${root}/sources/${encodeURIComponent(source)}/messages?after=${encodeURIComponent(after)}${snapshot?`&snapshot=${encodeURIComponent(snapshot)}`:''}`
    : values.offset ? root + '?offset=' + encodeURIComponent(values.offset) : root;
  const result = await readBoundContext(cfg, id, path);
  console.log(JSON.stringify(result));
}catch(error){
  console.error(error.message === 'CONTEXT_TEMPORARY'
    ? 'Unable to read task context: PCP context CLI / refresh - temporary service or connection failure. Retry on the next prompt.'
    : 'Unable to read task context: PCP context CLI / authorization - the current session could not verify access. Refresh on the next prompt.');
  process.exitCode=1;
}
