import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { boundedText } from '@/lib/bounded-body';
import { authenticateUi } from '@/lib/ui-auth';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { ApprovalError } from '@/lib/approval/component';
import { failure, reply } from '@/lib/approval/http';
import { bridgeAction, listTaskBridges, updateTaskBridge } from '@/lib/task-bridges';

export const dynamic = 'force-dynamic';

async function handle(request: NextRequest, write: boolean) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code: auth.code, error: auth.error}, auth.status);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (auth.actor.kind!=='user' || !cookie) throw new ApprovalError('OWNER_SIGN_IN_REQUIRED', 403);
    if (request.nextUrl.search) throw new ApprovalError('INVALID_BRIDGE_QUERY', 400);
    const body = write ? bridgeAction.safeParse(await boundedText(request, 4096).then(JSON.parse).catch(() => null)) : null;
    if (body && !body.success) throw new ApprovalError('INVALID_BRIDGE_REQUEST', 400);
    const action = body?.data;
    const owner = auth.actor.userId;
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    return reply(await db.transaction(async tx => {
      // Serialize duplicate commands before checking the exact session again.
      // A sign-out or account restriction can take effect during body transfer.
      if (action) await tx.execute(sql`SELECT pg_advisory_xact_lock(53,hashtext(${owner}))`);
      const [browser] = await tx.execute<{allowed: boolean; csrf_hash: string}>(sql`
        WITH held AS MATERIALIZED (
          SELECT w.csrf_hash,w.expires_at,
            ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS allowed
          FROM users u JOIN web_sessions w ON w.user_id=u.id
          WHERE u.id=${owner} AND w.id_hash=${sha256Hex(cookie)} FOR SHARE OF u,w
        )
        SELECT csrf_hash,allowed FROM held WHERE expires_at>clock_timestamp()`);
      if (!browser) throw new ApprovalError('SESSION_EXPIRED', 401);
      if (!browser.allowed) throw new ApprovalError('GROUP_REQUIRED', 403);
      if (!action) return listTaskBridges(tx, owner);
      if (!csrfMatches(request.headers.get(CSRF_HEADER), browser.csrf_hash)) throw new ApprovalError('CSRF_REJECTED', 403);
      const bridge = await updateTaskBridge(tx, owner, action);
      // Account and session rows are still held. Wall time may have advanced
      // while waiting for either task path, so recheck expiry before commit.
      const [live] = await tx.execute(sql`SELECT 1 FROM web_sessions
        WHERE id_hash=${sha256Hex(cookie)} AND expires_at>clock_timestamp()`);
      if (!live) throw new ApprovalError('SESSION_EXPIRED', 401);
      return {bridge};
    }));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error &&
      (error.code === '40001' || error.code === '40P01')) {
      return failure(new ApprovalError('BRIDGE_CHANGED', 409, 'Reload task bridges before deciding.'));
    }
    return failure(error);
  }
}

export const GET = (request: NextRequest) => handle(request, false);
export const POST = (request: NextRequest) => handle(request, true);
