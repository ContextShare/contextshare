import { taskContext } from './task-context.mjs';
const [adapter,id,action,value,after='0',snapshot,task]=process.argv.slice(2);
const enc=encodeURIComponent;
try {
  if (['task','history'].includes(action) && (!value || value==='.' || value==='..')) throw Error();
  if (action==='level' && !['L1','L2','L3'].includes(value)) throw Error();
  const path={
    level:(value==='L1'?'':'/tasks')+'?level='+enc(value)+'&offset='+enc(after),
    task:'/tasks/'+enc(value)+'?offset='+enc(after),
    manifest:`?offset=${enc(value || '0')}`,search:`/search?q=${enc(value || '')}`,
    history:`/sources/${enc(value)}/messages?after=${enc(after)}${snapshot?'&snapshot='+enc(snapshot):''}${task?'&task_id='+enc(task):''}`}[action];
  if(action!=='title' && typeof path!=='string')throw Error();
  console.log(await taskContext({adapter,id,title:action==='title'?value:undefined,path}) || 'No shared brief.');
}catch{console.error('Unable to read task context: adapter / check native ID, title, connection and run.');process.exitCode=1;}
