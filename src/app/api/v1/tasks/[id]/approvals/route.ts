import type { NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { ApprovalError } from '@/lib/approval/component';
import { ownerApproval } from '@/lib/approval/preference';
import { item, rows } from '@/lib/approval/store';
import { failure, reply } from '@/lib/approval/http';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: {params: {id: string}}) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({code: auth.code, error: auth.error}, auth.status);
    if (auth.actor.kind !== 'user') throw new ApprovalError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) throw new ApprovalError('SESSION_EXPIRED', 401);
    const raw = request.nextUrl.searchParams.get('page') ?? '1';
    if (!/^[1-9][0-9]{0,5}$/.test(raw)) throw new ApprovalError('INVALID_PAGE', 400);
    const page = Number(raw);
    const size = 5;
    return reply(await db.transaction(async tx => {
      if (!(await ownerApproval(auth.userId, tx)).enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
      const [task] = await tx.execute(sql`
        SELECT t.id FROM tasks t JOIN web_sessions w ON w.user_id=t.owner_user_id
        WHERE t.id=${params.id} AND t.owner_user_id=${auth.userId}
          AND w.id_hash=${sha256Hex(cookie)} AND w.expires_at>clock_timestamp()
        FOR SHARE OF t, w`);
      if (!task) throw new ApprovalError('TASK_NOT_FOUND', 404);
      // Page after all ownership and session filters, independently of the global inbox cap.
      const results = await rows(tx, auth.userId, sql`q.task_id=${params.id}`, auth.actor, false,
        { limit: size + 1, offset: (page - 1) * size });
      const items = results.slice(0, size).map(row => {
        const { id, state, question, decision, updated_at } = item(row);
        const choice = question.options.find(option => option.id === decision?.choice_id);
        return {
          id, state, title: question.title, at: decision?.at ?? updated_at,
          answer: choice?.label ?? decision?.choice_id ?? null,
        };
      });
      return { items, page, has_more: results.length > size };
    }));
  } catch (error) { return failure(error); }
}
