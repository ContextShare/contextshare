import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { authenticateUi } from '@/lib/ui-auth';
import { CSRF_HEADER, SESSION_COOKIE, csrfMatches, sha256Hex } from '@/lib/web-session';
import { humanSchema } from '@/lib/approval/contract';
import { approvalComponent, ApprovalError } from '@/lib/approval/component';
import { ownerApproval } from '@/lib/approval/preference';
import { inbox } from '@/lib/approval/store';
import { review } from '@/lib/approval/reviewer';
import { reply, readBody, failure } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

async function handle(request: NextRequest, write: boolean) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code:auth.code,error:auth.error},auth.status);
    if (auth.actor.kind !== 'user') throw new ApprovalError('OWNER_SIGN_IN_REQUIRED',403);
    if (!write) {
      const selected = z.string().uuid().optional().safeParse(request.nextUrl.searchParams.get('id') ?? undefined);
      if (!selected.success) throw new ApprovalError('INVALID_ID', 400);
      return reply(await db.transaction(async tx => {
        const component = await ownerApproval(auth.userId, tx);
        const items = component.enabled ? await inbox(tx, auth.actor, selected.data) : [];
        return {items, component};
      }));
    }
    if (!approvalComponent().enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED',503);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) throw new ApprovalError('SESSION_EXPIRED',401);
    const body = humanSchema.safeParse(await readBody(request));
    if (!body.success) throw new ApprovalError('INVALID_REVIEW',400);
    return reply(await db.transaction(async tx => {
      if (!(await ownerApproval(auth.userId, tx)).enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
      // The browser can sign out while its request body is still arriving.
      // Check expiry after the lock and keep logout serialized with the review.
      const [session] = await tx.execute<{csrf_hash: string}>(sql`
        WITH held AS MATERIALIZED (
          SELECT csrf_hash,expires_at FROM web_sessions
          WHERE id_hash=${sha256Hex(cookie)} AND user_id=${auth.actor.userId} FOR SHARE
        )
        SELECT csrf_hash FROM held WHERE expires_at > clock_timestamp()`);
      if (!session) throw new ApprovalError('SESSION_EXPIRED',401);
      if (!csrfMatches(request.headers.get(CSRF_HEADER), session.csrf_hash)) throw new ApprovalError('CSRF_REJECTED',403);
      return review(tx, auth.actor, body.data);
    }));
  } catch (error) { return failure(error); }
}

export const GET = (request: NextRequest) => handle(request, false);
export const POST = (request: NextRequest) => handle(request, true);
