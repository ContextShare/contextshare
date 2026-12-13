import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { issueLaunch } from '@/lib/task-launch';
import { boundedText } from '@/lib/bounded-body';
import { LifecycleError } from '@/lib/session-writer-lock';

export async function POST(request: NextRequest, {params}: {params:{id:string}}) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  const body = z.object({instance_id:z.string().min(1).max(128)}).strict().safeParse(await boundedText(request,1024).then(JSON.parse).catch(()=>null));
  if (auth.actor.kind !== 'user' || !body.success) return NextResponse.json({code:'INVALID_LAUNCH'}, {status:403});
  try {
    return NextResponse.json(await issueLaunch(auth.actor.userId,params.id,body.data.instance_id), {headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof LifecycleError) return NextResponse.json({code:error.code,error:error.message},{status:error.status});
    throw error;
  }
}
