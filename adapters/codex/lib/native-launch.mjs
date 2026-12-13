import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Create a durable native thread without running a model turn. Suppress hooks
// only during bootstrap: the interactive resume uses the installed hooks.
export async function createThread(cwd, title, codex = 'codex', codexHome = process.env.CODEX_HOME) {
  const child = spawn(codex, ['--disable','hooks','app-server'], {
    cwd,stdio:['pipe','pipe','ignore'],windowsHide:true,env:{...process.env,CODEX_HOME:codexHome},
  });
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  const output = lines[Symbol.asyncIterator]();
  child.stdin.on('error',()=>child.kill());
  const exit = once(child,'close').catch(()=>{});
  let seq=0;
  async function call(method,params) {
    const id=++seq;
    child.stdin.write(JSON.stringify({id,method,params})+'\n');
    while (true) {
      const line=await output.next();
      if(line.done)throw Error('CODEX_EXITED');
      const data=JSON.parse(line.value);
      if(data.id!==id)continue;
      if(data.error)throw Error('CODEX_PROTOCOL_ERROR');
      return data.result;
    }
  }
  const timer=setTimeout(()=>child.kill(),18000);
  try {
    await call('initialize',{clientInfo:{name:'pcp_launcher',version:'1.0'},capabilities:{experimentalApi:true}});
    child.stdin.write('{"method":"initialized"}\n');
    const {thread}=await call('thread/start',{cwd,ephemeral:false});
    const threadId=thread.id;
    if(!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(threadId) || !thread.path)throw Error('INVALID_THREAD');
    await call('thread/name/set',{threadId,name:title});
    await call('thread/inject_items',{threadId,items:[{type:'message',role:'developer',content:[{
      type:'input_text',text:'This session was opened from the PCP sprint board. Wait for the user to specify work.'
    }]}]});
    for(let i=0;i<40;i++) {
      if((await stat(thread.path).catch(()=>null))?.size) return {session_id:threadId,transcript_path:thread.path};
      await delay(50);
    }
    throw Error('THREAD_NOT_SAVED');
  } finally {
    child.stdin.end();
    const stop=setTimeout(()=>child.kill(),1500);
    await exit;
    clearTimeout(stop);clearTimeout(timer);
  }
}

export async function openTerminal(cwd, id, codex, terminal, codexHome = process.env.CODEX_HOME) {
  const args=['resume','--cd',cwd,id];
  const child=spawn(terminal,process.platform==='win32'?['new-tab',codex,...args]:['-e',codex,...args],
    {cwd,detached:true,stdio:'ignore',shell:false,env:{...process.env,CODEX_HOME:codexHome}});
  await once(child,'spawn');
  child.unref();
  const result=await Promise.race([once(child,'exit'),delay(750)]);
  if(result && result[0]!==0)throw Error('TERMINAL_EXITED');
}
