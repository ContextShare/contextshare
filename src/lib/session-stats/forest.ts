import { sql } from 'drizzle-orm';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import { visibleSessionsFilter } from '../session-access';
import { LifecycleError } from '../session-writer-lock';
import { approvedTaskBridgePairs } from '../task-bridges';
import type { ForestReference, ForestTask, StatsForest } from '../stats-forest';
import type { UiActor } from '../ui-auth';

type Personal = Extract<UiActor, {kind: 'user'}>;
type TaskRow = ForestTask & {
  personal: boolean;
  cut: boolean;
  publication: number | null;
  description_available: boolean;
  policy: boolean;
  account: boolean;
  homes: string[];
};
type Link = Pick<ForestReference, 'from' | 'to'> & {type: 'source_session' | 'linked_session'};

function referencesFor(rows: TaskRow[], links: Link[]): ForestReference[] {
  const tasks = new Map(rows.map(t => [t.id, t]));
  const scopes = new Map<string, {boundary: string | null; enabled: boolean}>();
  const references: ForestReference[] = [];
  for (const task of rows) {
    // Like contextScope, validate the full visible lineage before taking the
    // nearest policy. A missing parent must never reconnect two visible ends.
    const path: TaskRow[] = [];
    let row: TaskRow | undefined = task;
    while (row && path.length < 32 && !path.includes(row)) {
      path.push(row);
      row = row.parent_id === null ? undefined : tasks.get(row.parent_id);
    }
    if (row) continue;
    const policy = path.find(t => t.policy);
    const root = path[path.length - 1];
    const enabled = !policy || policy.account || policy.homes.includes(task.id);
    scopes.set(task.id, {boundary: policy?.id ?? (root.cut ? root.id : null), enabled});
    if (!enabled) continue;
    for (const source of path) {
      if (source !== task && (source.publication !== null || source.description_available)) {
        references.push({from: source.id, to: task.id, type: 'inherited_brief', revision: source.publication});
      }
      if (source === policy) break;
    }
  }
  for (const link of links) {
    const source = scopes.get(link.from), target = scopes.get(link.to);
    if (!source || !target?.enabled || source.boundary !== target.boundary) continue;
    // Cross-task continuations predate same-task resume. Both the source's
    // stored task and the destination's direct parent must still match.
    if (link.type === 'source_session' && tasks.get(link.to)?.parent_id !== link.from) continue;
    if (link.type === 'linked_session' && !source.enabled) continue;
    references.push({...link, revision: null});
  }
  return references;
}

// Count measured rounds across direct recordings. Prefer fresh work anywhere
// on the task, then the most recent session even if it has no measurements.
// Aggregate reporters and rounds separately so a second reporter never
// multiplies counts. Each lateral scan uses the session prefix of its key.
const taskSignals = sql`
  SELECT DISTINCT ON (e.task_id) e.task_id,
    sum(r.measured) OVER (PARTITION BY e.task_id)::float8 AS round_count,
    CASE WHEN p.working THEN 'working'
      WHEN r.state='complete' THEN 'turn_complete'
      WHEN r.state='cancelled' THEN 'interrupted'
      WHEN r.state='failed' THEN 'failed'
      WHEN NOT p.fresh THEN 'stale'
      ELSE 'unmeasured' END AS health
  FROM eligible e JOIN owned t ON t.id=e.task_id
  CROSS JOIN LATERAL (
    SELECT max(seen_at) AS seen_at, bool_or(fresh) AS fresh, bool_or(fresh AND activity='working') AS working
    FROM (SELECT seen_at, activity,
      seen_at>statement_timestamp()-(SELECT cutoff_seconds FROM site_settings WHERE id=1) * interval '1 second' AS fresh
      FROM session_presence WHERE session_id=e.id AND state<>'closed') reports
  ) p
  CROSS JOIN LATERAL (
    -- A newer unanchored or ambiguous round must not revive an old result.
    SELECT nullif(count(*) FILTER (WHERE anchored),0) AS measured,
      CASE WHEN count(*) FILTER (WHERE sequence=newest)=1
        THEN max(state) FILTER (WHERE sequence=newest AND anchored) END AS state
    FROM (
      SELECT s.state, s.sequence, max(s.sequence) OVER () AS newest, m.id IS NOT NULL AS anchored
      FROM session_stats s LEFT JOIN messages m ON m.id=s.message_id AND m.session_id=s.session_id
        AND (m.external_message_id=s.message_key OR (m.external_message_id IS NULL AND EXISTS (
          SELECT 1 FROM message_sync_keys k WHERE k.session_id=m.session_id
            AND k.message_id=m.id AND k.external_id=s.message_key)))
      WHERE s.session_id=e.id AND s.kind='round'
    ) rounds
  ) r
  WHERE e.mode<>'locked'
  ORDER BY e.task_id, (p.working IS TRUE) DESC, greatest(e.last_active,p.seen_at) DESC, e.id`;

// Admins can also see the legacy board structure. Explicit session links describe
// associations, not reads. Neither sibling access nor a shared project proves
// that context was used. No transcript, event payload or link label is read.
export async function readStatsForest(actor: Personal, cookieHash: string): Promise<StatsForest | {disabled: true}> {
  return db.transaction(async tx => {
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    const [owner] = await tx.execute<{permitted: boolean; enabled: boolean; admin: boolean}>(sql`
      SELECT ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS permitted, u.is_admin AS admin,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS enabled
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${actor.userId} AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()`);
    if (!owner) throw new LifecycleError('SESSION_EXPIRED', 401);
    if (!owner.permitted) throw new LifecycleError('FORBIDDEN', 403);
    if (!owner.enabled || !componentAvailable('contextstats')) return {disabled: true as const};

    const eligible = sql`
      SELECT sessions.id, sessions.task_id, sessions.project_id, sessions.mode,
        greatest(sessions.created_at,sessions.last_message_at) AS last_active FROM sessions
      WHERE sessions.owner_user_id=${actor.userId} AND NOT sessions.archived AND sessions.class<>'group'
        AND (${visibleSessionsFilter(actor) ?? sql`true`})`;
    // An admin can diagnose a zero using binding metadata only. Never widen
    // eligible, which feeds all measurements, context links and project tags.
    const showImports = actor.isAdmin && owner.admin;
    const rows = await tx.execute<TaskRow>(sql`
      WITH eligible AS (${eligible}), owned AS (
        SELECT id, parent_id, title, completed, position, updated_at, external_key,
          owner_user_id IS NOT NULL AS personal,
          coalesce(description ~ '[^[:space:]]',false) AS described
        FROM tasks WHERE owner_user_id=${actor.userId}
          OR (${showImports} AND owner_user_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM sessions other WHERE other.task_id=tasks.id
                AND other.owner_user_id<>${actor.userId}))
      ), signals AS (${taskSignals}), tags AS (
        SELECT tp.task_id, tp.project_id FROM task_projects tp JOIN owned t ON t.id=tp.task_id
        UNION SELECT task_id, project_id FROM eligible WHERE task_id IS NOT NULL AND project_id IS NOT NULL
      ), names AS (
        SELECT tags.task_id, jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name)
          ORDER BY lower(p.display_name), p.id) AS projects
        FROM tags JOIN projects p ON p.id=tags.project_id AND NOT p.archived
        WHERE p.owner_user_id=${actor.userId} OR p.id IN (SELECT project_id FROM eligible)
          OR (${showImports} AND p.owner_user_id IS NULL AND EXISTS (SELECT 1 FROM owned o WHERE o.id=tags.task_id AND NOT o.personal))
        GROUP BY tags.task_id
      ), permissions AS (
        SELECT p.task_id, bool_or(i.scope_session_id IS NULL AND i.client_type IN ('plugin','helper')) AS account,
          jsonb_agg(DISTINCT e.task_id) FILTER (WHERE e.task_id IS NOT NULL) AS homes
        FROM task_context_policies p JOIN plugin_instances i ON i.owner_user_id=p.owner_user_id
          AND jsonb_typeof(p.instance_ids)='array' AND p.instance_ids ? i.id
          AND NOT i.revoked AND i.credential_expires_at>clock_timestamp()
          AND i.purpose='upload' AND i.desired_config @> '{"sync_enabled":true}'::jsonb
        LEFT JOIN connection_sessions c ON i.scope_session_id IS NULL AND i.client_type NOT IN ('plugin','helper')
          AND c.instance_id=i.id
          AND c.purpose='upload' AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp())
        LEFT JOIN eligible e ON e.id=coalesce(i.scope_session_id,c.session_id)
        WHERE p.owner_user_id=${actor.userId} AND p.enabled
        GROUP BY p.task_id
      )
      SELECT t.id, t.title, t.personal, parent.id AS parent_id, t.completed, t.updated_at,
        t.parent_id IS NOT NULL AND parent.personal IS NOT TRUE AS cut,
        coalesce(s.n,0) AS session_count, g.round_count, coalesce(g.health,'unmeasured') AS health,
        CASE WHEN ${showImports} AND s.n IS NULL THEN (
          SELECT jsonb_build_object(
            'direct',count(*),
            'unowned',count(*) FILTER (WHERE d.owner_user_id IS NULL),
            'archived',count(*) FILTER (WHERE d.archived),
            'group',count(*) FILTER (WHERE d.class='group'),
            'key_elsewhere',count(*)=0 AND EXISTS (
              SELECT 1 FROM sessions m WHERE m.external_key=t.external_key AND m.task_id IS NOT NULL
            ))
          FROM sessions d WHERE d.task_id=t.id
        ) END AS binding,
        coalesce(n.projects,'[]'::jsonb) AS projects,
        p.task_id IS NOT NULL AS policy, coalesce(a.account,false) AS account, coalesce(a.homes,'[]'::jsonb) AS homes,
        b.publication, b.present IS NULL AND t.described AS description_available
      FROM owned t LEFT JOIN owned parent ON parent.id=t.parent_id
      LEFT JOIN (SELECT task_id,count(*)::integer AS n FROM eligible GROUP BY task_id) s ON s.task_id=t.id
      LEFT JOIN signals g ON g.task_id=t.id
      LEFT JOIN names n ON n.task_id=t.id
      LEFT JOIN task_context_policies p ON p.task_id=t.id
      LEFT JOIN permissions a ON a.task_id=t.id
      LEFT JOIN LATERAL (
        SELECT true AS present, CASE WHEN revision>0 AND jsonb_typeof(body->'goal')='string' AND (body->>'goal') ~ '[^[:space:]]'
          THEN revision END AS publication
        FROM task_published_briefs WHERE task_id=t.id AND publisher=${actor.userId}
        ORDER BY revision DESC LIMIT 1
      ) b ON true
      ORDER BY t.completed,t.position,t.updated_at DESC,t.id`);

    const links = await tx.execute<Link>(sql`
      WITH eligible AS (${eligible})
      SELECT a.task_id AS "from", b.task_id AS "to", 'source_session' AS type
        FROM session_continuations c JOIN eligible a ON a.id=c.source_id AND a.task_id=c.parent_id
        JOIN eligible b ON b.id=c.destination_id
        WHERE c.owner_user_id=${actor.userId} AND a.task_id<>b.task_id
      UNION
      SELECT least(a.task_id,b.task_id), greatest(a.task_id,b.task_id), 'linked_session'
        FROM session_links l JOIN eligible a ON a.id=l.session_a JOIN eligible b ON b.id=l.session_b
        WHERE a.task_id<>b.task_id
      ORDER BY 1,2,3`);

    const tasks: ForestTask[] = rows.map(({id, title, parent_id, completed, session_count, round_count, health, projects, updated_at, personal, binding}) => ({
      ...(!personal ? {legacy: true as const} : {}),
      ...(binding ? {binding} : {}),
      id, title, parent_id, completed, session_count, round_count, health, projects, updated_at: new Date(updated_at).toISOString(),
    }));
    const references = referencesFor(rows.filter(row => row.personal), links);
    // Show explicit grants in the same owner snapshot. A common root alone
    // never produces a pairwise connection or implies a recorded read.
    for (const bridge of await approvedTaskBridgePairs(actor.userId, tx)) {
      references.push({from: bridge.source_task_id, to: bridge.reader_task_id, type: 'task_bridge', revision: null});
    }
    return {tasks, references};
  }, {isolationLevel: 'repeatable read', accessMode: 'read only'});
}
