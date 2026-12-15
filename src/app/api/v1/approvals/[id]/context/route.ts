import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { ApprovalError } from '@/lib/approval/component';
import { ownerApproval } from '@/lib/approval/preference';
import { latestContext } from '@/lib/approval/store';
import { failure, reply } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}: {params: {id: string}}) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code:auth.code,error:auth.error},auth.status);
    if (auth.actor.kind !== 'user') throw new ApprovalError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) throw new ApprovalError('SESSION_EXPIRED', 401);
    const id = z.string().uuid().safeParse(params.id);
    if (!id.success) throw new ApprovalError('CONTEXT_NOT_FOUND', 404);
    return reply(await db.transaction(async tx => {
      if (!(await ownerApproval(auth.userId, tx)).enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
      return latestContext(tx, auth.actor, sha256Hex(cookie), id.data);
    }));
  } catch (error) { return failure(error); }
}
