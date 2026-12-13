import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { boundedText } from '@/lib/bounded-body';
import { authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { launchTarget, launchTicket } from '@/lib/task-launch';
import { LifecycleError } from '@/lib/session-writer-lock';

export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED',401);
  const body = z.object({ticket:launchTicket}).strict().safeParse(await boundedText(request,1024).then(JSON.parse).catch(()=>null));
  if (!body.success) return pluginError('INVALID_LAUNCH',400);
  try {
    const {task,project} = await db.transaction(tx=>launchTarget(tx,instance,body.data.ticket,false));
    return NextResponse.json({task_id:task.id,title:task.title,project_key:project?.canonical_key}, {headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    throw error;
  }
}
