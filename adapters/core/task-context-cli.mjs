import { parseArgs } from 'node:util';
import { contextQuery } from '../codex/lib/context.mjs';
import { contextRoot, taskContext } from './task-context.mjs';

const enc = encodeURIComponent;
function entity(value) {
  if (!value || value==='.' || value==='..' || value.includes('\0')) throw Error('INVALID_ID');
  return enc(value);
}

function offset(value = '0') {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('INVALID_CURSOR');
  return value;
}

function history(id, args, single) {
  const {positionals,values} = parseArgs({args,allowPositionals:true,options:{task:{type:'string',multiple:true}}});
  const named = values.task ?? [];
  if (positionals.length>4 || named.length>1) throw Error('INVALID_TASK');
  if (single) {
    const [source,snapshot,ordinal,start] = positionals;
    if (!source || source.includes('\0') || !snapshot || !ordinal) throw Error('INVALID_MESSAGE');
    const query=contextQuery([id,source,'--snapshot',snapshot,'--ordinal',ordinal,'--offset',offset(start),
      ...(named.length ? ['--task',named[0]] : [])]);
    return query.path.slice(contextRoot.length);
  }
  const [source,after,snapshot,legacyTask] = positionals;
  if (named.length && legacyTask!==undefined) throw Error('INVALID_TASK');
  const task = named[0] ?? legacyTask;
  return `/sources/${entity(source)}/messages?after=${offset(after)}` +
    (snapshot ? '&snapshot='+enc(snapshot) : '') + (task!==undefined ? '&task_id='+entity(task) : '');
}

function listing(id,action,args) {
  const {positionals,values} = parseArgs({args,allowPositionals:true,options:{
    path:{type:'string',multiple:true},'no-files':{type:'boolean',multiple:true},cursor:{type:'string',multiple:true},
  }});
  const level=action==='level' ? positionals.shift() : undefined;
  if ((action==='level' && !level) || positionals.length>1) throw Error('INVALID_ARGS');
  // Share the exact path, count and duplicate checks with the Codex client.
  // No local file is opened and only the requested paths go on the wire.
  const cursors=values.cursor ?? [];
  if (cursors.length && positionals.length) throw Error('INVALID_CURSOR');
  const query=contextQuery([id,...(level ? ['--level',level] : []),
    ...(cursors.length ? cursors.map(v=>'--cursor='+v) : ['--offset',offset(positionals[0])]),
    ...(values.path ?? []).map(file=>'--path='+file),
    ...(values['no-files'] ?? []).map(()=>'--no-files')]);
  return query.path.slice(contextRoot.length);
}

function command(id,action,args) {
  const [value,parameter,start] = args;
  if (action==='feedback' && [2,3].includes(args.length) && /^[a-f0-9-]{36}$/i.test(value) &&
      ['useful','not_useful'].includes(parameter) && (start===undefined || /^[a-f0-9]{64}$/.test(start)))
    return {feedback:{receipt:value,feedback:parameter,rule_key:start}};
  if (action==='report-rule' && args.length===4)
    return {report:{receipt:value,key:parameter,outcome:start,evidence:args[3]}};
  if (action==='rule' && [2,3].includes(args.length) && /^[a-f0-9]{64}$/.test(value) && ['apply','skip'].includes(parameter))
    return {rule:{key:value,choice:parameter,evidence:start}};
  if (action==='history' || action==='message') return {path:history(id,args,action==='message')};
  if (action==='level' || action==='manifest') return {path:listing(id,action,args)};
  if (['task','versions','revision'].includes(action)) {
    const {positionals,values}=parseArgs({args,allowPositionals:true,options:{cursor:{type:'string',multiple:true}}});
    if (values.cursor?.length) {
      if (positionals.length!==(action==='revision' ? 2 : 1)) throw Error('INVALID_CURSOR');
      const query=contextQuery([id,'--task',positionals[0],...(action==='versions' ? ['--versions'] :
        action==='revision' ? ['--revision',positionals[1]] : []),...values.cursor.map(v=>'--cursor='+v)]);
      return {path:query.path.slice(contextRoot.length)};
    }
  }
  const max = action==='revision' ? 3 : ['task','versions'].includes(action) ? 2 : 1;
  if (args.length > max) throw Error('INVALID_ARGS');
  switch (action) {
    case 'title':
      if (!value?.trim()) throw Error('INVALID_TITLE');
      return {title:value};
    case 'task': return {path:`/tasks/${entity(value)}?offset=${offset(parameter)}`};
    case 'versions': return {path:`/tasks/${entity(value)}?versions=1&offset=${offset(parameter)}`};
    case 'revision': return {path:`/tasks/${entity(value)}?revision=${entity(parameter)}` +
      (start===undefined ? '' : '&offset='+offset(start))};
    case 'search': return {path:'/search?q='+enc(value || '')};
    default: throw Error('INVALID_ACTION');
  }
}

try {
  const [adapter,id,action,...args] = process.argv.slice(2);
  const input = command(id,action,args);
  console.log(await taskContext({adapter,id,...input}) || 'No shared brief.');
} catch (error) {
  // Argument parser errors can echo identifiers or search text. Never print them.
  console.error(error.ruleGuidance ?? (error.message==='CONTEXT_BUSY'
    ? 'PCP is refreshing context. Retry the command shortly.'
    : error.code==='CONTEXT_DESCRIPTION_CHANGED'
    ? 'The task description changed. Request the first page again or open a specific revision.'
    : error.message==='CONTEXT_SNAPSHOT_EXPIRED'
    ? 'This transcript snapshot has expired. Request the first page again.'
    : 'Unable to read task context. Check the native ID, arguments, connection and run.'));
  process.exitCode=1;
}
