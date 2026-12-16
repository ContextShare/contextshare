import { parseArgs } from 'node:util';
import { taskContext } from './task-context.mjs';

const enc = encodeURIComponent;
function entity(value) {
  if (!value || value==='.' || value==='..' || value.includes('\0')) throw Error('INVALID_ID');
  return enc(value);
}

function offset(value = '0') {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('INVALID_CURSOR');
  return value;
}

function history(args) {
  const {positionals,values} = parseArgs({args,allowPositionals:true,options:{task:{type:'string',multiple:true}}});
  const [source,after,snapshot,legacyTask] = positionals;
  const named = values.task ?? [];
  if (positionals.length>4 || named.length>1 || (named.length && legacyTask!==undefined)) throw Error('INVALID_TASK');
  const task = named[0] ?? legacyTask;
  return `/sources/${entity(source)}/messages?after=${offset(after)}` +
    (snapshot ? '&snapshot='+enc(snapshot) : '') + (task!==undefined ? '&task_id='+entity(task) : '');
}

function command(action,args) {
  const [value,parameter,start] = args;
  if (action==='history') return {path:history(args)};
  const max = action==='revision' ? 3 : ['level','task','versions'].includes(action) ? 2 : 1;
  if (args.length > max) throw Error('INVALID_ARGS');
  switch (action) {
    case 'title':
      if (!value?.trim()) throw Error('INVALID_TITLE');
      return {title:value};
    case 'level':
      if (!['L1','L2','L3'].includes(value)) throw Error('INVALID_LEVEL');
      return {path:(value==='L1' ? '' : '/tasks')+'?level='+value+'&offset='+offset(parameter)};
    case 'task': return {path:`/tasks/${entity(value)}?offset=${offset(parameter)}`};
    case 'versions': return {path:`/tasks/${entity(value)}?versions=1&offset=${offset(parameter)}`};
    case 'revision': return {path:`/tasks/${entity(value)}?revision=${entity(parameter)}` +
      (start===undefined ? '' : '&offset='+offset(start))};
    case 'manifest': return {path:'?offset='+offset(value)};
    case 'search': return {path:'/search?q='+enc(value || '')};
    default: throw Error('INVALID_ACTION');
  }
}

try {
  const [adapter,id,action,...args] = process.argv.slice(2);
  const input = command(action,args);
  console.log(await taskContext({adapter,id,...input}) || 'No shared brief.');
} catch (error) {
  // Argument parser errors can echo identifiers or search text. Never print them.
  console.error(error.message==='CONTEXT_BUSY'
    ? 'PCP is refreshing context. Retry the command shortly.'
    : error.message==='CONTEXT_SNAPSHOT_EXPIRED'
    ? 'This transcript snapshot has expired. Request the first page again.'
    : 'Unable to read task context. Check the native ID, arguments, connection and run.');
  process.exitCode=1;
}
