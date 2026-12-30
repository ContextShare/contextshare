import { activeAccount } from '@/lib/oidc-access';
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
  const account = await activeAccount(tx,actor.userId,sha256Hex(cookie),'share');
  if (!account) throw new LifecycleError('SESSION_EXPIRED', 401);
  if (!account.allowed) throw new LifecycleError('GROUP_REQUIRED', 403);
  if (write && !csrfMatches(request.headers.get(CSRF_HEADER), account.csrf_hash)) {
    throw new LifecycleError('CSRF_REJECTED', 403);
  }
  if (!task) throw new LifecycleError(missing, 404);
  return actor.userId;
}
