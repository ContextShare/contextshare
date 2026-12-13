#!/usr/bin/env node
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, constants, mkdir, realpath } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { call, json, load, origin } from '../lib/instance.mjs';
import { lifecycleFile, runLifecycle } from '../lib/lifecycle.mjs';
import { repositoryKey } from '../lib/launch.mjs';
import { taskTitle } from '../lib/task-title.mjs';
import { createThread, openTerminal } from '../lib/native-launch.mjs';

const port=17643;
async function executable(name) {
  for(const dir of process.env.PATH.split(delimiter).filter(isAbsolute)) {
    const file=join(dir,name);
    if(await access(file,constants.X_OK).then(()=>true,()=>false))return file;
  }
  throw Error(`Missing local executable: ${name}`);
}

export function launcherServer(base,detect,start) {
  let busy=false;
  return createServer({requestTimeout:5000,headersTimeout:5000},async (req,res)=>{
    const reply=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    if(req.headers.host!==`127.0.0.1:${res.socket.localPort}` || req.headers.origin!==base)
      return reply(403,{code:'ORIGIN_REJECTED'});
    res.setHeader('Access-Control-Allow-Origin',base);
    res.setHeader('Access-Control-Allow-Private-Network','true');
    res.setHeader('Access-Control-Allow-Headers','content-type');
    res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    if(req.method==='OPTIONS')return reply(204,{});
    if(req.url==='/detect' && req.method==='GET') {
      try {return reply(200,await detect());} catch {return reply(503,{code:'LOCAL_INSTANCE_UNAVAILABLE'});}
    }
    if(req.url!=='/launch' || req.method!=='POST' || req.headers['content-type']!=='application/json')return reply(400,{});
    if(busy)return reply(409,{code:'BUSY'});
    busy=true;
    try {
      let body='';
      for await(const chunk of req){body+=chunk;if(body.length>256)return reply(413,{});}
      let value;
      try {value=JSON.parse(body);}catch{return reply(400,{});}
      if(!value || typeof value.ticket!=='string' || !/^[a-f0-9]{64}$/.test(value.ticket) || Object.keys(value).length!==1)return reply(400,{});
      return reply(200,await start(value.ticket));
    } catch(e) {
      const code=['TASK_ALREADY_ASSIGNED','TASK_ARCHIVED','LAUNCH_NOT_AVAILABLE','SYNC_DISABLED'].includes(e.code)?e.code:'LOCAL_LAUNCH_FAILED';
      console.error('Unable to launch session: local Codex launcher / request -',code);
      return reply(409,{code});
    } finally {busy=false;}
  });
}

export async function main(roots) {
  const base=origin((await load()).baseUrl);
  const win=process.platform==='win32';
  const codex=await executable(win?'codex.exe':'codex');
  const terminal=await executable(win?'wt.exe':'x-terminal-emulator');
  await promisify(execFile)(codex,['--version'],{timeout:5000});
  const workspaces=new Map();
  for (const root of roots) {
    const dir=await realpath(root),key=await repositoryKey(dir);
    if(!key)throw Error('Local checkout needs a Git origin');
    workspaces.set(key,dir);
  }
  async function local() {
    const cfg=await load();
    const s=await json(join(cfg.stateDir,'settings.json'));
    if(origin(cfg.baseUrl)!==base || !s.instance_id || s.purpose!=='upload' || s.session_id || !s.config?.sync_enabled)
      throw Object.assign(Error(),{code:'SYNC_DISABLED'});
    return {...cfg,instanceId:s.instance_id,deviceId:s.device_id};
  }
  const server=launcherServer(base,async()=>{
    const {instanceId,deviceId}=await local();
    return {agent:'codex',instance_id:instanceId,device_id:deviceId};
  },async ticket=>{
    const cfg=await local();
    const task=await call(cfg,'task-launch',{ticket},fetch,8000);
    const dir=workspaces.get(task.project_key);
    const cwd=dir && await repositoryKey(dir)===task.project_key ? dir : join(cfg.stateDir,'scratch',createHash('sha256').update(task.task_id).digest('hex'));
    if(!dir || cwd!==dir)await mkdir(cwd,{recursive:true,mode:0o700});
    const title=taskTitle(task.title) || 'Open sprint task';
    const thread=await createThread(cwd,title,codex,cfg.codexHome);
    const hook={...thread,hook_event_name:'SessionStart',task_title:title,cwd};
    let state;
    try {state=await runLifecycle(cfg,hook,fetch,{launchTicket:ticket});}
    catch(error) {
      // Registration may have committed before the first receipt failed.
      // Keep the same thread; ordinary hooks will retry the pending sync.
      state=await json(lifecycleFile(cfg,thread.session_id),null);
      if(state?.instanceId!==cfg.instanceId || state?.status!=='active')throw error;
    }
    if(!state?.remoteId || state.taskId!==task.task_id)throw Error('BIND_FAILED');
    try {await openTerminal(cwd,thread.session_id,codex,terminal,cfg.codexHome);}
    catch {return {task_id:state.taskId,session_id:state.remoteId,terminal:false};}
    return {task_id:state.taskId,session_id:state.remoteId,terminal:true};
  });
  server.listen(port,'127.0.0.1',()=>console.info(`PCP: Codex launcher listening on loopback for ${base}`));
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)main(process.argv.slice(2)).catch(error=>{
  console.error('Unable to enable launch: local Codex launcher / startup -',error.code || error.message);process.exitCode=1;
});
