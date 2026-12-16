import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable } from '@/lib/component-settings';
import { db } from '@/lib/db';
import type { RuleTask } from '@/lib/rules/task-forest';
import { assemblePrompt, type PromptRow } from '@/lib/rules/task-prompts';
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

      // Read the complete chain and its current revisions in one statement.
      // A 33rd row detects excessive depth (including corrupt parent cycles).
      // No source messages, connection IDs, launch keys or history are read.
      const path = await tx.execute<PromptRow>(sql`
        WITH RECURSIVE path AS (
          SELECT t.id, t.parent_id, 1 AS depth FROM tasks t
          WHERE t.id=${id} AND t.owner_user_id=${owner}
          UNION ALL
          SELECT t.id, t.parent_id, p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
          WHERE p.depth<33 AND t.owner_user_id=${owner}
        )
        SELECT t.id, t.title, t.description, r.id::text AS revision, COALESCE(r.generated, false) AS generated,
          b.revision AS publication, b.body->>'goal' AS goal, b.body->>'constraints' AS constraints,
          b.body->>'acceptance' AS acceptance, policy.revision AS policy_revision,
          CASE WHEN policy.owner_user_id=${owner} AND policy.enabled AND jsonb_typeof(policy.instance_ids)='array'
            THEN jsonb_array_length(policy.instance_ids)>0 ELSE false END AS sharing,
          policy.launch_key IS NOT NULL AS repository_bound
        FROM path p JOIN tasks t ON t.id=p.id
        LEFT JOIN task_context_policies policy ON policy.task_id=t.id
        LEFT JOIN LATERAL (
          SELECT id, generated FROM task_context_revisions WHERE task_id=t.id ORDER BY id DESC LIMIT 1
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT revision, body FROM task_published_briefs WHERE task_id=t.id AND publisher=${owner}
          ORDER BY revision DESC LIMIT 1
        ) b ON true
        ORDER BY p.depth`);
      const result = assemblePrompt(path);
      return result ? reply(result) : absent();
    });
  } catch {
    return reply({ code: 'RULES_UNAVAILABLE' }, 500);
  }
}
