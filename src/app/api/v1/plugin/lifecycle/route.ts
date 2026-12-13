import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { pluginConfigSchema } from '@/lib/plugin-contract';
import { boundedText } from '@/lib/bounded-body';
import { updateLifecycleMetadata } from '@/lib/session-lifecycle';
import { recordingSession } from '@/lib/delegation-recording';
import { acquireInTransaction, heartbeatSessionWriterLock, releaseSessionWriterLock, LifecycleError } from '@/lib/session-writer-lock';
import { logError } from '@/lib/logging';
export const dynamic = 'force-dynamic';
import { adapter, nativeId, launchKey } from '@/lib/launch-parent';
import { launchTicket } from '@/lib/task-launch';
const schema = z.object({native_id:nativeId.optional(),adapter:adapter.optional(),session_id:z.string().min(1).optional(),run_id:z.string().uuid(),
  project_key:launchKey.optional(),parent_native_id:nativeId.optional(),launch_ticket:launchTicket.optional(),
  resume_from:z.string().regex(/^ses_[\w-]{1,128}$/).optional(),expected_parent:z.string().regex(/^tsk_[\w-]{1,128}$/).optional(),
  action:z.enum(['start','heartbeat','end']),title:z.string().trim().min(1).max(200).optional(),summary:z.string().trim().min(1).max(4000).optional(),
}).strict().refine(b=>b.resume_from ? b.action==='start' && !!b.native_id && !b.session_id && !b.project_key && !b.parent_native_id : !b.expected_parent)
  .refine(b=>!b.launch_ticket || (b.action==='start' && !!b.native_id && !b.session_id && !b.resume_from &&
    !b.parent_native_id && !b.project_key && (!b.adapter || b.adapter==='codex')))
  .refine(b=>!b.parent_native_id || (b.action==='start' && !!b.native_id && !b.session_id &&
    b.native_id!==b.parent_native_id && (b.adapter==='opencode')===b.parent_native_id.startsWith('ses_')));
export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED',401);
  const parsed = schema.safeParse(await boundedText(request,16384).then(JSON.parse).catch(()=>null));
  if (!parsed.success) return pluginError('INVALID_LIFECYCLE_REQUEST',400);
  const b=parsed.data, owner=`plugin:${instance.id}`;
  if (b.action !== 'end' && !pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) return pluginError('SYNC_DISABLED',409);
  try {
    return await db.transaction(async tx=>{
      const session=await recordingSession(tx,instance,b,b.action==='start',b.action==='end');
      if (b.action==='end') {
        await releaseSessionWriterLock(tx,session.id,b.run_id,owner);
        return NextResponse.json({session_id:session.id,released:true},{headers:{'Cache-Control':'no-store'}});
      }
      const lease=b.action==='start' ? await acquireInTransaction(tx,session.id,b.run_id,owner) : await heartbeatSessionWriterLock(tx,session.id,b.run_id,owner);
      const updated=session.archived ? session : await updateLifecycleMetadata(tx,session.id,b,owner);
      return NextResponse.json({session_id:session.id,task_id:updated.taskId,external_key:session.externalKey,title:updated.title,summary:updated.contextSummary,lease}, {headers:{'Cache-Control':'no-store'}});
    });
  } catch(error) {
    if(error instanceof LifecycleError) return pluginError(error.code,error.status);
    logError({consequence:'Unable to update session lifecycle',moduleProcess:'session lifecycle / transaction',cause:'registration, writer acquisition or metadata update failed',error});
    return pluginError('LIFECYCLE_FAILED',500);
  }
}
