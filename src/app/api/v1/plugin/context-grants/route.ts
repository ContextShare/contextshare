import { NextRequest } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { authenticatePlugin } from '@/lib/plugin-auth';
import { resolveLifecycleSession } from '@/lib/session-lifecycle';
import { LifecycleError } from '@/lib/session-writer-lock';
import { mintContextGrant } from '@/lib/task-context';
import { contextJson, contextError } from '@/lib/context-response';
import { boundedJson } from '@/lib/bounded-body';
export const dynamic='force-dynamic';
import { adapter, nativeId } from '@/lib/launch-parent';
const schema=z.object({native_id:nativeId.optional(),adapter:adapter.optional(),session_id:z.string().min(1).optional(),run_id:z.string().uuid()}).strict();
export async function POST(request: NextRequest) {
  try {
    const instance=await authenticatePlugin(request);
    if(!instance) throw new LifecycleError('INSTANCE_CREDENTIAL_REJECTED',401);
    const body=schema.safeParse(await boundedJson(request,4096));
    if(!body.success) throw new LifecycleError('INVALID_CONTEXT_REQUEST',400);
    const home=await db.transaction(tx=>resolveLifecycleSession(tx,instance,body.data));
    return contextJson(await mintContextGrant(instance,home.id,body.data.run_id));
  } catch(error) {return contextError(error);}
}
