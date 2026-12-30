import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { completeDelegation } from '@/lib/delegation-completion';
import { adapter, nativeId } from '@/lib/launch-parent';
import { logError } from '@/lib/logging';
import { accountDevice, pluginPost, pluginError, requireUpload } from '@/lib/plugin-auth';
import { LifecycleError } from '@/lib/session-writer-lock';

export const dynamic = 'force-dynamic';
const completion = z.object({
  action: z.literal('assignment_completed'),
  native_id: nativeId, adapter: adapter.optional(), run_id: z.string().uuid(),
  child_session_id: z.string().regex(/^ses_[\w-]{1,128}$/),
  task_id: z.string().regex(/^tsk_[\w-]{1,128}$/),
  completion_id: z.string().uuid().transform(id=>id.toLowerCase()),
  completed_at: z.string().datetime({offset:true}),
}).strict();

export const POST = pluginPost({
  schema: completion, invalid: 'INVALID_DELEGATION_COMPLETION', limit: 4096,
  authorize: instance => accountDevice(instance) ? requireUpload(instance) : pluginError('DEVICE_REQUIRED', 403),
}, async (instance, body) => {
  try {
    const result = await db.transaction(tx=>completeDelegation(tx,instance,body));
    return NextResponse.json(result,{headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    logError({consequence:'Unable to archive assignment',moduleProcess:'delegation completion / transaction',
      cause:'archive or audit write failed',error});
    return pluginError('DELEGATION_COMPLETION_FAILED',500);
  }
});
