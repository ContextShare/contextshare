import { sql, type SQL } from 'drizzle-orm';
import { approvalComponent } from './approval/component';
import { ownedQuestions } from './approval/store';
import { componentSettings } from './component-settings';
import { db } from './db';
import { catalogText, literalLike, type SearchFilters } from './search-filters';
import type { SearchHit, SearchScope } from './search-options';
import type { SearchQuery } from './search-query';
import type { UiActor } from './ui-auth';

type Category = 'approvals' | 'rules' | 'artifacts' | 'stats' | 'messaging';
type Resources = Partial<Record<Category, {total: number; hits: SearchHit[]}>>;
type Row = {id: string; title: string; total: number; task_id?: string; session_id?: string; project_id?: string};
const encode = encodeURIComponent;

// For task additions, mirror ruleScope's owner boundary, closest policy and
// nearest project binding. An old rule must disappear after a task is unlinked.
const boundRule = sql`EXISTS (
  WITH RECURSIVE chain AS (
    SELECT id,parent_id,1 depth FROM tasks WHERE id=n.task_id AND owner_user_id=n.owner_id
    UNION ALL SELECT t.id,t.parent_id,c.depth+1 FROM chain c JOIN tasks t ON c.parent_id=t.id
      WHERE t.owner_user_id=n.owner_id AND c.depth<33
  ), policy AS (
    SELECT c.depth,p.* FROM chain c JOIN task_context_policies p ON p.task_id=c.id
      ORDER BY c.depth LIMIT 1
  ), lineage AS (
    SELECT * FROM chain WHERE depth<=coalesce((SELECT depth FROM policy),32)
  ), links AS (
    SELECT l.depth,t.project_id FROM lineage l JOIN task_projects t ON t.task_id=l.id
    UNION ALL SELECT l.depth,r.project_id FROM lineage l JOIN rule_task_projects r ON r.task_id=l.id
      JOIN projects p ON p.id=r.project_id AND p.canonical_key=r.repository WHERE r.owner_id=n.owner_id
  )
  SELECT 1 WHERE NOT EXISTS (SELECT FROM chain WHERE depth>32)
    AND NOT EXISTS (SELECT FROM policy WHERE NOT enabled OR owner_user_id IS DISTINCT FROM n.owner_id
      OR CASE WHEN jsonb_typeof(instance_ids)='array' THEN jsonb_array_length(instance_ids)=0 ELSE true END
      OR (launch_key IS NOT NULL AND launch_key<>n.repository))
    AND (EXISTS (SELECT FROM links WHERE project_id=n.project_id AND depth=(SELECT min(depth) FROM links))
      OR (NOT EXISTS (SELECT FROM links) AND n.repository=(SELECT launch_key FROM policy)))
)`;

/** Core owns the catalog. The optional ranking engine never receives these
 * records. Read names, counts and access from the same database snapshot. */
export async function searchResources(actor: UiActor, query: SearchQuery, filters: SearchFilters,
  scope: SearchScope, limit = 20): Promise<Resources> {
  const owner = actor.userId;
  const visible = filters.sessions ?? sql`true`;
  const match = (field: SQL) => catalogText(query, term => sql`(${field}) ILIKE ${literalLike(term)}`) ?? sql`true`;
  return db.transaction(async tx => {
    const result: Resources = {};
    const [account] = actor.kind === 'user' ? await tx.execute<{prefs: unknown}>(sql`
      SELECT component_preferences AS prefs FROM users WHERE id=${owner} AND is_admin=${actor.isAdmin} FOR SHARE`) : [];
    if (actor.kind === 'user' && !account) return result;
    const enabled = new Set(componentSettings(account?.prefs).components.filter(c => c.enabled).map(c => c.id));
    async function collect(key: Category, source: SQL, href: (r: Row) => string) {
      const selected = scope === 'all' || scope === key;
      if (!selected) {
        const [count] = await tx.execute<{total: number}>(sql`SELECT count(*)::int AS total FROM (${source}) matches`);
        result[key] = {total: count.total, hits: []};
        return;
      }
      const rows = await tx.execute<Row>(sql`SELECT *, (count(*) OVER ())::int AS total FROM (${source}) matches
        ORDER BY activity DESC, id LIMIT ${limit}`);
      result[key] = {total: rows[0]?.total ?? 0, hits: rows.map(row => ({id: row.id, title: row.title, href: href(row)}))};
    }
    if (account && enabled.has('contextapproval') && approvalComponent().enabled) {
      await collect('approvals', sql`
        SELECT q.id::text AS id, q.question->>'title' AS title, q.updated_at AS activity
        ${ownedQuestions()}
        WHERE q.owner_id=${owner} AND (${visible}) AND ${match(sql`concat_ws(' ',q.id,q.task_id,q.session_id,
          q.device_id,q.agent,q.project_id,q.question->>'title',q.question->>'where',q.question->>'why',
          q.question->>'how',q.question->>'context',q.question->'options',q.clarification,q.decision->>'reason')`)}`,
        r => '/approvals?id=' + encode(r.id));
    }
    if (enabled.has('contextartifacts')) {
      const files = account ? sql`
        SELECT f.id::text AS id, f.name AS title, f.updated_at AS activity, tasks.id AS task_id, NULL::text AS session_id
        FROM task_assets f JOIN tasks ON tasks.id=f.task_id
        WHERE f.owner_user_id=${owner} AND tasks.owner_user_id=${owner} AND (${filters.tasks ?? sql`true`})
          AND ${match(sql`f.name`)}
        UNION ALL` : sql``;
      await collect('artifacts', sql`${files}
        SELECT a.id, a.filename AS title, a.created_at AS activity, NULL::text AS task_id, sessions.id AS session_id
        FROM attachments a JOIN messages m ON m.id=a.message_id AND m.session_id=a.session_id
        JOIN sessions ON sessions.id=a.session_id
        WHERE NOT sessions.archived AND (${visible}) AND ${match(sql`a.filename`)}`,
        r => r.task_id ? '/artifacts?task_id=' + encode(r.task_id) + '&file_id=' + encode(r.id)
          : '/dashboard?session=' + encode(r.session_id!));
    }
    if (account && enabled.has('contextrules')) {
      await collect('rules', sql`
        SELECT n.id::text AS id,v.title,v.created_at AS activity,n.project_id,n.task_id
        FROM rule_nodes n JOIN projects ON projects.id=n.project_id AND projects.canonical_key=n.repository
        JOIN LATERAL (SELECT * FROM rule_revisions WHERE owner_id=n.owner_id AND node_id=n.id
          ORDER BY revision DESC LIMIT 1) v ON true
        JOIN rule_bodies b ON b.owner_id=v.owner_id AND b.digest=v.digest
        WHERE n.owner_id=${owner} AND NOT projects.archived AND v.state<>'retired'
          AND (projects.owner_user_id=${owner} OR (${actor.isAdmin} AND projects.owner_user_id IS NULL))
          AND projects.canonical_key ~ '^git:[a-z0-9.-]+(/[a-z0-9_.-]+)+$'
          AND (${filters.projects ?? sql`true`})
          AND (n.task_id IS NULL OR (${boundRule} AND EXISTS (
            SELECT FROM tasks WHERE tasks.id=n.task_id AND (${filters.tasks ?? sql`true`}))))
          AND ${match(sql`concat_ws(' ',v.title,n.repository,v.paths,b.body)`)}`,
        r => '/rules?project_id=' + encode(r.project_id!) + '&rule_id=' + encode(r.id)
          + (r.task_id ? '&task_id=' + encode(r.task_id) : ''));
    }
    if (account && enabled.has('contextstats')) {
      await collect('stats', sql`
        SELECT sessions.id,sessions.title,sessions.updated_at AS activity FROM sessions
        WHERE sessions.owner_user_id=${owner} AND NOT sessions.archived AND sessions.class<>'group' AND (${visible})
          AND EXISTS (SELECT FROM session_stats e JOIN messages m ON m.id=e.message_id AND m.session_id=e.session_id
            WHERE e.session_id=sessions.id AND (m.external_message_id=e.message_key
              OR (m.external_message_id IS NULL AND EXISTS (SELECT FROM message_sync_keys k
                WHERE k.message_id=m.id AND k.session_id=m.session_id AND k.external_id=e.message_key)))
            AND ${match(sql`concat_ws(' ',sessions.title,e.kind,e.tool,e.action,e.state)`)})`,
        r => '/dashboard?session=' + encode(r.id) + '&stats=1');
    }
    // Messaging is part of core. Use the same session visibility predicate as
    // the transcript, including principal links and admin-only group chats.
    await collect('messaging', sql`
      SELECT sessions.id,sessions.title,sessions.updated_at AS activity FROM sessions
      WHERE NOT sessions.archived AND (${visible}) AND sessions.external_key ~ '^pcp:(dm|group):'
        AND (${match(sql`sessions.title`)} OR EXISTS (SELECT FROM messages m WHERE m.session_id=sessions.id
          AND ${match(sql`m.content`)}))`, r => '/dashboard?session=' + encode(r.id));
    return result;
  }, {isolationLevel: 'repeatable read'});
}
