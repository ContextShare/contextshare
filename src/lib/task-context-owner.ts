import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';
import type { UiActor } from './ui-auth';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from './web-session';

// Task context settings belong to the owner, independent of the optional
// Rules preview. Recheck the exact session after body transfer and task locks.
export async function lockContextOwner(tx: LifecycleTx, request: NextRequest, actor: UiActor, taskId: string,
  missing: 'BRIEF_OWNER_REQUIRED' | 'CONTEXT_POLICY_OWNER_REQUIRED') {
  if (actor.kind !== 'user') throw new LifecycleError('ACCOUNT_REQUIRED', 403);
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (!cookie) throw new LifecycleError('SESSION_EXPIRED', 401);
  const write = request.method === 'PUT';
  const [task] = await tx.execute(sql`SELECT id FROM tasks WHERE id=${taskId} AND owner_user_id=${actor.userId}
    ${write ? sql`FOR UPDATE` : sql`FOR SHARE`}`);
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  const [account] = await tx.execute<{allowed: boolean; csrf_hash: string}>(sql`
    WITH held AS MATERIALIZED (
      SELECT w.expires_at, w.csrf_hash,
        ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS allowed
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${actor.userId} AND w.id_hash=${sha256Hex(cookie)}
      FOR SHARE OF u,w
    )
    SELECT csrf_hash,allowed FROM held WHERE expires_at>clock_timestamp()`);
  if (!account) throw new LifecycleError('SESSION_EXPIRED', 401);
  if (!account.allowed) throw new LifecycleError('GROUP_REQUIRED', 403);
  if (write && !csrfMatches(request.headers.get(CSRF_HEADER), account.csrf_hash)) {
    throw new LifecycleError('CSRF_REJECTED', 403);
  }
  if (!task) throw new LifecycleError(missing, 404);
  return actor.userId;
}
