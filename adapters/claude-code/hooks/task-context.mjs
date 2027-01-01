import { taskContext, unavailableContext } from '../../core/task-context.mjs';
let input='';
for await(const chunk of process.stdin)input+=chunk;
let event;
function emit(additionalContext) {
  if (additionalContext) console.log(JSON.stringify({hookSpecificOutput:{hookEventName:event,additionalContext}}));
}
try {
  const payload=JSON.parse(input);
  event=payload.hook_event_name;
  if (!['SessionStart','UserPromptSubmit','SessionEnd'].includes(event)) throw Error('INVALID_HOOK_EVENT');
  const {session_id:id,cwd,parent_session_id:parent}=payload;
  emit(await taskContext({adapter:'claude',id,cwd,parent,end:event==='SessionEnd',reset:event==='SessionStart'}));
} catch {
  // stderr alone cannot invalidate instructions retained across prompts.
  if (event==='SessionStart' || event==='UserPromptSubmit') emit(unavailableContext);
  else console.error('Unable to synchronize this Claude Code session with ContextShare.');
}
