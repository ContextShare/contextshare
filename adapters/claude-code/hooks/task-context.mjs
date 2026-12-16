import { taskContext } from '../../core/task-context.mjs';
let input='';
for await(const chunk of process.stdin)input+=chunk;
try {
  const {session_id:id,hook_event_name:event,cwd,parent_session_id:parent}=JSON.parse(input);
  const additionalContext=await taskContext({adapter:'claude',id,cwd,parent,end:event==='SessionEnd',
    reset:event==='SessionStart'});
  if(additionalContext)console.log(JSON.stringify({hookSpecificOutput:{hookEventName:event,additionalContext}}));
}catch{console.error('Unable to load shared goals: Claude Code / PCP connection or lease unavailable.');}
