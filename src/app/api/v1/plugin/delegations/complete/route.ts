import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from '@/lib/bounded-body';
import { db } from '@/lib/db';
import { completeDelegation } from '@/lib/delegation-completion';
import { adapter, nativeId } from '@/lib/launch-parent';
import { logError } from '@/lib/logging';
import { accountDevice, authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { pluginConfigSchema } from '@/lib/plugin-contract';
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

export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED',401);
  if (!accountDevice(instance)) return pluginError('DEVICE_REQUIRED',403);
  if (!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) return pluginError('SYNC_DISABLED',409);
  const body = completion.safeParse(await boundedText(request,4096).then(JSON.parse).catch(()=>null));
  if (!body.success) return pluginError('INVALID_DELEGATION_COMPLETION',400);
  try {
    const result = await db.transaction(tx=>completeDelegation(tx,instance,body.data));
    return NextResponse.json(result,{headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    logError({consequence:'Unable to archive assignment',moduleProcess:'delegation completion / transaction',
      cause:'archive or audit write failed',error});
    return pluginError('DELEGATION_COMPLETION_FAILED',500);
  }
}
