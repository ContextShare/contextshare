import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable } from '@/lib/component-settings';
import { db } from '@/lib/db';
import type { RuleTask } from '@/lib/rules/task-forest';
import { taskSnapshotHeader } from '@/lib/rules/task-prompts';
import { taskSnapshot } from '@/lib/rules/task-snapshot';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const absent = () => reply({ code: 'TASK_NOT_FOUND' }, 404);

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({ code: auth.code }, auth.status);
    // Editing a board, administering the site or seeing an attached session
    // does not confer ownership of another account's published instructions.
    if (auth.actor.kind !== 'user') return reply({ code: 'ACCOUNT_REQUIRED' }, 403);
    const owner = auth.actor.userId;
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return reply({ code: 'SESSION_EXPIRED' }, 401);
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    const query = request.nextUrl.searchParams;
    return await db.transaction(async tx => {
      // Hold the account and this exact browser session for both reads.
      // A revocation, group change or opt-out may precede lock acquisition.
      const [account] = await tx.execute<{permitted: boolean; enabled: boolean}>(sql`
        WITH held AS MATERIALIZED (
          SELECT w.expires_at,
            ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS permitted,
            u.component_preferences->'contextrules' IS DISTINCT FROM 'false'::jsonb AS enabled
          FROM users u JOIN web_sessions w ON w.user_id=u.id
          WHERE u.id=${owner} AND w.id_hash=${sha256Hex(cookie)}
          FOR SHARE OF u,w
        )
        SELECT permitted,enabled FROM held WHERE expires_at>clock_timestamp()`);
      if (!account) return reply({ code: 'SESSION_EXPIRED' }, 401);
      if (!account.permitted) return reply({ code: 'GROUP_REQUIRED' }, 403);
      if (!account.enabled || !componentAvailable('contextrules')) return reply({ code: 'COMPONENT_DISABLED' }, 409);
      if ([...query.keys()].some(key => key !== 'task_id') || query.getAll('task_id').length > 1) {
        return reply({ code: 'INVALID_RULES_QUERY' }, 400);
      }
      const id = query.get('task_id');
      if (id === null) {
        // Load the entire owner forest, independently of paged session lists.
        // A foreign or unowned parent appears exactly like a missing parent.
        const tasks = await tx.execute<RuleTask>(sql`
          SELECT t.id, parent.id AS "parentId", t.title, t.completed
          FROM tasks t LEFT JOIN tasks parent ON parent.id=t.parent_id AND parent.owner_user_id=${owner}
          WHERE t.owner_user_id=${owner}
          ORDER BY t.completed, t.position, t.updated_at DESC, t.id`);
        return reply({ tasks });
      }
      if (!id || id.length > 256 || id.includes('\0')) return absent();

      const { prompt, snapshot } = await taskSnapshot(tx, owner, id);
      if (!prompt) return absent();
      const response = reply(prompt);
      if (snapshot) response.headers.set(taskSnapshotHeader, snapshot);
      return response;
    });
  } catch {
    return reply({ code: 'RULES_UNAVAILABLE' }, 500);
  }
}
