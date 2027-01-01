#!/usr/bin/env node
import { load, json } from '../lib/instance.mjs';
import { join } from 'node:path';
import { contextQuery, isManifestPath, readBoundContext, decideRule, reportBoundRule, submitFeedback, withRetrieval } from '../lib/context.mjs';
const args=process.argv.slice(2);
let subject='task context';
if (args.length<=2 && ['-h','--help'].includes(args.at(-1))) {
  console.log(`Usage  node pcp-context.mjs THREAD_ID [options]

Use the current thread ID supplied by the hook. For a handoff, give
the next agent only the task ID. All reads require the active writer.

  --task TASK_ID                      Open an eligible task by ID
  --task TASK_ID --versions           List earlier descriptions
  --task TASK_ID --revision ID        Read ID, current or before:ID
  --level L1 [--path FILE | --no-files]
                                      This task and published Rules
  --rule KEY apply|skip "EVIDENCE"    Check a task condition, then refresh L1
  --report-rule RETRIEVAL_ID KEY applied|not_applied "EVIDENCE"
                                      Report how a received instruction was used
                                      Keep notes factual, secret-free and under 501 characters
  --feedback RETRIEVAL_ID useful|not_useful [RULE_KEY]
                                      Rate a received response or one included rule
  --level L2                          Parent, siblings and approved shortcuts
  --level L3                          Same root or shared active projects
  --search QUERY                      Search authorized sources
  SESSION_ID [AFTER] [SNAPSHOT] [--task TASK_ID]
  SESSION_ID --snapshot UUID --ordinal N --offset OFFSET [--task TASK_ID]

Continue lists, task details and revisions with --cursor=NEXT_CURSOR
when supplied. Otherwise use --offset NEXT_OFFSET. For a partial task
description use --revision current --cursor=DESCRIPTION_CURSOR along
with --task TASK_ID. Repeat --path for affected repository-relative
files. Only use --no-files when the task touches no files. If the files
are unknown, omit both. For an unassigned session, omit --task.
Only Rules from your current task path supply inherited instructions.`);
} else try {
  const decision=args[1]==='--rule';
  const feedback=args[1]==='--feedback';
  const report=args[1]==='--report-rule';
  if ((report && args.length!==6) || (decision && ![4,5].includes(args.length)) || (feedback && ![4,5].includes(args.length))) throw Error('INVALID_CONTEXT_ARGS');
  const {id,path} = contextQuery(decision || feedback || report ? [args[0]] : args);
  if (isManifestPath(path)) subject='task context or remote Rules';
  if(!id || (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID.toLowerCase() !== id.toLowerCase()))throw Error('INVALID_SESSION_ID');
  const cfg=await load();
  const settings=await json(join(cfg.stateDir,'settings.json'),null);
  cfg.instanceId=settings?.instance_id;cfg.deviceId=settings?.device_id;
  if(settings?.config?.sync_enabled !== true) throw Error('SYNC_DISABLED');
  const result = feedback ? await submitFeedback(cfg,id,{receipt:args[2],feedback:args[3],rule_key:args[4]}) :
    report ? await reportBoundRule(cfg,id,{receipt:args[2],key:args[3],outcome:args[4],evidence:args[5]}) :
    decision ? await decideRule(cfg,id,args[2],args[3],fetch,args[4]) : withRetrieval(await readBoundContext(cfg, id, path));
  console.log(JSON.stringify(result));
}catch(error){
  console.error(args[1]==='--feedback'
    ? 'Unable to record context feedback. Check the retrieval ID, current writer, included rule and previous rating.'
    : args[1]==='--report-rule'
    ? 'Rule report unsaved. Check the Rules receipt, revision key, note and current writer. A prior report cannot be replaced.'
    : args[1]==='--rule'
    ? error.ruleGuidance || 'Unable to save this task decision. The rule, active writer or task may have changed. Refresh L1 and check the current choice.'
    : error.message === 'INVALID_CONTEXT_ARGS' || [400,413,414,431].includes(error.status)
    ? 'Check the context CLI arguments and cursor. Use --path only with a manifest, once per distinct repository-relative file. Use --no-files only with --level L1 and without --path. For task history use --task TASK_ID with either --versions or --revision REVISION_ID. For a long turn use SESSION_ID --snapshot SNAPSHOT_ID --ordinal N --offset OFFSET. Shorten large selections.'
    : error.message === 'CONTEXT_DISCOVERY_UNAVAILABLE'
    ? 'This PCP server does not provide L2 or L3 discovery. Run the manifest command without --level to list available sources.'
    : error.message === 'CONTEXT_DESCRIPTION_CHANGED'
    ? 'The task description changed. Request the first page again or open a specific revision.'
    : error.message === 'CONTEXT_SNAPSHOT_CHANGED'
    ? 'The source history changed. Start a new history read from the first page without a snapshot ID.'
    : error.message === 'CONTEXT_SNAPSHOT_EXPIRED'
    ? 'This history snapshot has expired. Start a new history read without a snapshot ID.'
    : error.status===404
    ? 'Unable to read this source. Check the task, session or revision ID and current permissions.'
    : error.message === 'CONTEXT_TEMPORARY'
    ? `PCP could not refresh ${subject} because the writer is busy or the service is temporarily unavailable. Retry on the next prompt.`
    : `PCP could not read ${subject} because the current session could not verify access. Refresh on the next prompt.`);
  process.exitCode=1;
}
