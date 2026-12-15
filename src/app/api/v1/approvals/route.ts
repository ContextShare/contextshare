import type { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { authenticateUi } from '@/lib/ui-auth';
import { humanSchema } from '@/lib/approval/contract';
import { approvalComponent, ApprovalError } from '@/lib/approval/component';
import { inbox } from '@/lib/approval/store';
import { review } from '@/lib/approval/reviewer';
import { reply, readBody, failure } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

async function handle(request: NextRequest, write: boolean) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code:auth.code,error:auth.error},auth.status);
    if (auth.actor.kind !== 'user') throw new ApprovalError('OWNER_SIGN_IN_REQUIRED',403);
    const component = approvalComponent();
    if (!write) {
      const items = component.enabled ? await db.transaction(tx => inbox(tx, auth.actor)) : [];
      return reply({items,component});
    }
    if (!component.enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED',503);
    const body = humanSchema.safeParse(await readBody(request));
    if (!body.success) throw new ApprovalError('INVALID_REVIEW',400);
    return reply(await db.transaction(tx => review(tx, auth.actor, body.data)));
  } catch (error) { return failure(error); }
}

export const GET = (request: NextRequest) => handle(request, false);
export const POST = (request: NextRequest) => handle(request, true);
