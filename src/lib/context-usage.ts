import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { componentAvailable } from './component-settings';
import { db } from './db';
import { LifecycleError } from './session-writer-lock';
import {
  contextKinds, contextLevels, contextThresholds as thresholds,
  type ContextKind, type ContextLevel, type ContextUsage, type ContextWarning,
} from './context-usage-contract';

type Retrieval = {
  ownerId: string;
  sessionId: string;
  taskId: string | null;
  kind: ContextKind;
  level: ContextLevel;
  response: unknown;
  references: ReadonlyArray<{taskId: string | null; sessionId?: string | null; value: unknown}>;
};

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

// An event can be visible via the general activity log. Count distinct
// sources within the account without recording their IDs or titles there.
function sourceKey(owner: string, type: 'session' | 'task', id: string) {
  return createHash('sha256').update(JSON.stringify([owner, type, id])).digest('hex');
}

/**
 * Measure a successful JSON response before HTTP compression. Each reference
 * is a disjoint piece of the response. Outer keys and separators count only
 * towards total bytes. The task and session dimensions can overlap.
 *
 * Recording belongs to PCP core and continues when the Stats display is off.
 * Measurement failure must never withhold context from an authorized reader.
 */
export async function recordContextUsage(input: Retrieval) {
  try {
    const {ownerId, sessionId, taskId, kind, level, response, references} = input;
    if (!ownerId || !sessionId || !taskId || !contextKinds.includes(kind) || !contextLevels.includes(level)) return;
    const tasks = new Set<string>(), sessions = new Set<string>();
    const bytes = size(response);
    let otherTaskBytes = 0, otherSessionBytes = 0;
    for (const ref of references) {
      const task = ref.taskId && ref.taskId !== taskId ? ref.taskId : null;
      const session = ref.sessionId && ref.sessionId !== sessionId ? ref.sessionId : null;
      if (!task && !session) continue;
      const length = ref.value === response ? bytes : size(ref.value);
      if (task) { tasks.add(task); otherTaskBytes += length; }
      if (session) { sessions.add(session); otherSessionBytes += length; }
    }
    if (otherTaskBytes > bytes || otherSessionBytes > bytes) throw new Error('Overlapping context references');
    const details = {
      v: 1, task_id: taskId, kind, level, bytes,
      other_task_bytes: otherTaskBytes, other_session_bytes: otherSessionBytes,
      other_tasks: Array.from(tasks, id => sourceKey(ownerId, 'task', id)),
      other_sessions: Array.from(sessions, id => sourceKey(ownerId, 'session', id)),
    };
    // Only serialize the closed set of measurements, never input, response
    // fragments, question text, HTTP headers, URLs or credentials.
    await db.execute(sql`
      INSERT INTO events (id,session_id,action,actor,details_json,created_at)
      SELECT 'evt_'||gen_random_uuid()::text,s.id,'context.usage',${'user:'+ownerId},
        ${JSON.stringify(details)}::text::jsonb,clock_timestamp()
      FROM sessions s JOIN tasks t ON t.id=s.task_id AND t.owner_user_id=s.owner_user_id
      WHERE s.id=${sessionId} AND s.task_id=${taskId} AND s.owner_user_id=${ownerId}
        AND NOT s.archived AND s.class<>'group' AND s.mode<>'locked'`);
  } catch {
    console.warn('Unable to record context usage. This retrieval will be unmeasured.');
  }
}

type Scope = {sessionId: string | null; taskId: string | null; days: number};
type Aggregate = Omit<ContextUsage, 'days' | 'status' | 'reasons'> & Record<ContextWarning, boolean | null>;

/** Report only measurements for owned, individual home sessions. Filter by
 * the task at retrieval time so a later move cannot relabel past bandwidth. */
export async function readContextUsage(ownerId: string, cookieHash: string, scope: Scope)
  : Promise<ContextUsage | {disabled: true}> {
  return db.transaction(async tx => {
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    const [owner] = await tx.execute<{permitted: boolean; enabled: boolean}>(sql`
      SELECT ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS permitted,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS enabled
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${ownerId} AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()`);
    if (!owner) throw new LifecycleError('SESSION_EXPIRED', 401);
    if (!owner.permitted) throw new LifecycleError('FORBIDDEN', 403);
    if (!owner.enabled || !componentAvailable('contextstats')) return {disabled: true as const};

    const eligible = sql`s.owner_user_id=${ownerId} AND NOT s.archived AND s.class<>'group' AND s.mode<>'locked'`;
    const {days, sessionId, taskId} = scope;
    if (sessionId || taskId) {
      const [owned] = await tx.execute(sessionId
        ? sql`SELECT 1 FROM sessions s WHERE ${eligible} AND s.id=${sessionId}`
        : sql`SELECT 1 FROM tasks WHERE owner_user_id=${ownerId} AND id=${taskId}`);
      if (!owned) throw new LifecycleError('NOT_FOUND', 404);
    }

    // Group within PostgreSQL. The Stats component receives only aggregates,
    // even when the requested interval covers many retrievals. Validate the
    // event format before casting to ignore legacy or partial measurements.
    const [result] = await tx.execute<{report: Aggregate}>(sql`
      WITH raw AS MATERIALIZED (
        SELECT e.session_id, e.details_json AS d
        FROM events e JOIN sessions s ON s.id=e.session_id
        JOIN tasks home ON home.id=e.details_json->>'task_id' AND home.owner_user_id=${ownerId}
        WHERE ${eligible} AND e.action='context.usage' AND e.actor=${'user:'+ownerId}
          AND e.created_at BETWEEN now()-${days}::int*interval '24 hours' AND now()
          ${sessionId ? sql`AND e.session_id=${sessionId}` : sql``}
          ${taskId ? sql`AND home.id=${taskId}` : sql``}
          AND e.details_json->'v'='1'::jsonb
          AND e.details_json->>'kind' IN ('L1','list','detail','history','search')
          AND e.details_json->>'level' IN ('L1','L2','L3','direct')
          AND jsonb_typeof(e.details_json->'bytes')='number' AND e.details_json->>'bytes' ~ '^[1-9][0-9]{0,11}$'
          AND jsonb_typeof(e.details_json->'other_task_bytes')='number'
          AND e.details_json->>'other_task_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(e.details_json->'other_session_bytes')='number'
          AND e.details_json->>'other_session_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(e.details_json->'other_tasks')='array'
          AND jsonb_typeof(e.details_json->'other_sessions')='array'
      ), measured AS MATERIALIZED (
        SELECT session_id,d->>'kind' AS kind,d->>'level' AS level,
          (d->>'bytes')::bigint AS bytes,(d->>'other_task_bytes')::bigint AS task_bytes,
          (d->>'other_session_bytes')::bigint AS session_bytes,
          d->'other_tasks' AS other_tasks,d->'other_sessions' AS other_sessions
        FROM raw WHERE (d->>'other_task_bytes')::bigint <= (d->>'bytes')::bigint
          AND (d->>'other_session_bytes')::bigint <= (d->>'bytes')::bigint
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements((d->'other_tasks')||(d->'other_sessions')) ref
            WHERE jsonb_typeof(ref.value)<>'string' OR ref.value='""'::jsonb
          )
      ), targets AS (
        SELECT DISTINCT session_id,t.id
        FROM measured CROSS JOIN LATERAL jsonb_array_elements_text(other_tasks) t(id)
      ), reads AS (
        -- Discovery contributes to bandwidth, but titles alone cannot signal
        -- drift. Count the two dimensions independently to avoid overlap.
        SELECT * FROM measured WHERE kind IN ('detail','history')
      ), widths AS (
        SELECT session_id, bool_or(wide) AS breadth FROM (
          SELECT session_id, count(DISTINCT t.id)>=${thresholds.otherTasks} AS wide
            FROM reads CROSS JOIN LATERAL jsonb_array_elements_text(other_tasks) t(id) GROUP BY session_id
          UNION ALL
          SELECT session_id, count(DISTINCT s.id)>=${thresholds.otherSessions} AS wide
            FROM reads CROSS JOIN LATERAL jsonb_array_elements_text(other_sessions) s(id) GROUP BY session_id
        ) dimensions GROUP BY session_id
      ), totals AS (
        SELECT session_id,count(*) AS requests,sum(bytes) AS bytes,
          sum(task_bytes) AS task_bytes,sum(session_bytes) AS session_bytes,
          greatest(sum(task_bytes) FILTER (WHERE kind IN ('detail','history')),
            sum(session_bytes) FILTER (WHERE kind IN ('detail','history'))) AS external_bytes
        FROM measured GROUP BY session_id
      ), signals AS (
        SELECT totals.*,coalesce(widths.breadth,false) AS breadth,
          coalesce(external_bytes,0)>=${thresholds.otherTaskBytes} AS volume,
          bytes>=${thresholds.shareMinimumBytes} AND coalesce(external_bytes,0)*100>=bytes*${thresholds.sharePercent} AS share
        FROM totals LEFT JOIN widths USING (session_id)
      ), kinds AS (
        SELECT kind,count(*) AS requests,sum(bytes) AS bytes FROM measured GROUP BY kind
      ), levels AS (
        SELECT level,count(*) AS requests,sum(bytes) AS bytes FROM measured GROUP BY level
      )
      SELECT jsonb_build_object(
        'requests',coalesce(sum(requests),0),'bytes',coalesce(sum(bytes),0),
        'other_task_bytes',coalesce(sum(task_bytes),0),'other_session_bytes',coalesce(sum(session_bytes),0),
        'other_tasks',(SELECT count(DISTINCT id) FROM targets),
        'other_sessions',(SELECT count(DISTINCT i.id) FROM measured
          CROSS JOIN LATERAL jsonb_array_elements_text(other_sessions) i(id)),
        'home_sessions',count(*),'warning_sessions',count(*) FILTER (WHERE breadth OR volume OR share),
        'breadth',bool_or(breadth),'volume',bool_or(volume),'share',bool_or(share),
        'by_kind',coalesce((SELECT jsonb_agg(k ORDER BY kind) FROM kinds k),'[]'::jsonb),
        'by_level',coalesce((SELECT jsonb_agg(l ORDER BY level) FROM levels l),'[]'::jsonb)
      ) AS report FROM signals`);
    const {breadth, volume, share, ...summary} = result.report;
    const reasons: ContextWarning[] = [];
    if (breadth) reasons.push('breadth');
    if (volume) reasons.push('volume');
    if (share) reasons.push('share');
    const status: ContextUsage['status'] = !summary.requests ? 'unmeasured' : reasons.length ? 'warning' : 'measured';
    return {...summary, days, reasons, status};
  }, {isolationLevel: 'repeatable read', accessMode: 'read only'});
}
