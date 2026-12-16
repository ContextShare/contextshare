import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { componentAvailable } from './component-settings';
import { db } from './db';
import { LifecycleError } from './session-writer-lock';
import {
  contextKinds, contextLevels, contextThresholds as thresholds, warningPageSize,
  type ContextKind, type ContextLevel, type ContextUsage, type ContextWarning,
} from './context-usage-contract';

type Retrieval = {
  ownerId: string;
  sessionId: string;
  taskId: string | null;
  kind: ContextKind;
  level: ContextLevel;
  response: unknown;
  references: ReadonlyArray<{
    taskId: string | null;
    sessionId?: string | null;
    value: unknown;
    // Only descriptions and message bodies present in this reference.
    content?: ReadonlyArray<string | null>;
  }>;
  // For an empty unchanged check, response still holds the equivalent JSON
  // receipt so Rules savings remain comparable across client versions.
  l1?: {full: unknown; withRules: unknown; result: 'history' | 'rules_only' | 'unchanged'; noContent?: boolean};
};

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

// An event can be visible via the general activity log. Count distinct
// sources within the account without recording their IDs or titles there.
function sourceKey(owner: string, type: 'session' | 'task', id: string) {
  return createHash('sha256').update(JSON.stringify([owner, type, id])).digest('hex');
}

/**
 * Measure a successful response body before HTTP compression. Each reference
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
    const readTasks = new Set<string>(), readSessions = new Set<string>();
    const noContent = kind === 'L1' && level === 'L1' && input.l1?.result === 'unchanged' &&
      input.l1.noContent === true && references.length === 0;
    const jsonBytes = size(response);
    const bytes = noContent ? 0 : jsonBytes;
    let otherTaskBytes = 0, otherSessionBytes = 0;
    let contentBytes = 0, externalContentBytes = 0;
    for (const ref of references) {
      const task = ref.taskId && ref.taskId !== taskId ? ref.taskId : null;
      const session = ref.sessionId && ref.sessionId !== sessionId ? ref.sessionId : null;
      const text = (kind === 'detail' || kind === 'history') && ref.content
        ? ref.content.reduce((n, value) => value?.trim() ? n + Buffer.byteLength(value, 'utf8') : n, 0)
        : 0;
      contentBytes += text;
      if (!task && !session) continue;
      // An external transcript can belong to both another session and
      // another task. Count the text just once, including in mixed reads.
      externalContentBytes += text;
      if (text && task) readTasks.add(task);
      if (text && session) readSessions.add(session);
      const length = ref.value === response ? bytes : size(ref.value);
      if (task) { tasks.add(task); otherTaskBytes += length; }
      if (session) { sessions.add(session); otherSessionBytes += length; }
    }
    if (Math.max(otherTaskBytes, otherSessionBytes, contentBytes) > bytes) throw new Error('Overlapping context references');
    let l1;
    if (kind === 'L1' && input.l1) {
      const {full, withRules, result} = input.l1;
      const withRulesBytes = withRules === response ? jsonBytes : size(withRules);
      const fullBytes = full === withRules ? withRulesBytes : size(full);
      // Omitting the receipt saves its envelope in addition to the history.
      const rulesSaved = withRulesBytes - jsonBytes;
      l1 = {result, full_bytes:fullBytes, history_saved_bytes:fullBytes - rulesSaved - bytes,
        rules_saved_bytes:rulesSaved, ...(noContent ? {no_content:true} : {})};
    }
    const details = {
      v: 2, task_id: taskId, kind, level, bytes, l1,
      content_bytes:contentBytes, external_content_bytes:externalContentBytes,
      read_tasks:Array.from(readTasks, id => sourceKey(ownerId, 'task', id)),
      read_sessions:Array.from(readSessions, id => sourceKey(ownerId, 'session', id)),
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

type Scope = {sessionId: string | null; taskId: string | null; days: number; warningPage?: number};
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
    const {days, sessionId, taskId, warningPage} = scope;
    if (sessionId || taskId) {
      // A session can move. Authorize both resources now and use the task
      // recorded on the event below to preserve the original warning scope.
      const [owned] = await tx.execute(sql`
        SELECT 1 WHERE ${sessionId ? sql`EXISTS (
          SELECT 1 FROM sessions s WHERE ${eligible} AND s.id=${sessionId})` : sql`true`}
        AND ${taskId ? sql`EXISTS (
          SELECT 1 FROM tasks WHERE owner_user_id=${ownerId} AND id=${taskId})` : sql`true`}`);
      if (!owned) throw new LifecycleError('NOT_FOUND', 404);
    }

    // Resolve titles only for the requested page of eligible home sessions.
    // Neither hashed references nor source session names leave the database.
    const warnings = warningPage ? sql`, 'warning_page', (
      SELECT jsonb_build_object('page',${warningPage}::int,
        'items',coalesce(jsonb_agg(w ORDER BY w.last_external_at DESC,w.session_id),'[]'::jsonb))
      FROM (
        SELECT sig.session_id,left(s.title,180) AS title,sig.last_external_at,
          sig.read_tasks,sig.read_sessions,sig.content_bytes,sig.external_bytes AS external_content_bytes,
          array_remove(ARRAY[
            CASE WHEN sig.breadth THEN 'breadth' END,
            CASE WHEN sig.volume THEN 'volume' END,
            CASE WHEN sig.share THEN 'share' END
          ],NULL) AS reasons
        FROM signals sig JOIN sessions s ON s.id=sig.session_id
        WHERE ${eligible} AND (sig.breadth OR sig.volume OR sig.share)
        ORDER BY sig.last_external_at DESC,sig.session_id
        LIMIT ${warningPageSize} OFFSET ${(warningPage-1)*warningPageSize}
      ) w
    )` : sql``;

    // Aggregate in the same snapshot as the optional page. Validate the
    // event format before casting to ignore legacy or partial measurements.
    const [result] = await tx.execute<{report: Aggregate}>(sql`
      WITH raw AS MATERIALIZED (
        SELECT e.session_id, e.created_at, e.details_json AS d
        FROM events e JOIN sessions s ON s.id=e.session_id
        JOIN tasks home ON home.id=e.details_json->>'task_id' AND home.owner_user_id=${ownerId}
        WHERE ${eligible} AND e.action='context.usage' AND e.actor=${'user:'+ownerId}
          AND e.created_at BETWEEN now()-${days}::int*interval '24 hours' AND now()
          ${sessionId ? sql`AND e.session_id=${sessionId}` : sql``}
          ${taskId ? sql`AND home.id=${taskId}` : sql``}
          AND e.details_json->'v' IN ('1'::jsonb,'2'::jsonb)
          AND e.details_json->>'kind' IN ('L1','list','detail','history','search')
          AND e.details_json->>'level' IN ('L1','L2','L3','direct')
          AND jsonb_typeof(e.details_json->'bytes')='number' AND e.details_json->>'bytes' ~ '^(0|[1-9][0-9]{0,11})$'
          AND jsonb_typeof(e.details_json->'other_task_bytes')='number'
          AND e.details_json->>'other_task_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(e.details_json->'other_session_bytes')='number'
          AND e.details_json->>'other_session_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(e.details_json->'other_tasks')='array'
          AND jsonb_typeof(e.details_json->'other_sessions')='array'
      ), valid AS MATERIALIZED (
        -- Earlier events measured response fragments. Keep this traffic
        -- visible without inferring content or savings from metadata.
        SELECT session_id,created_at,d,d->'v'='1'::jsonb AS legacy FROM raw
        WHERE d->'v'='1'::jsonb OR (
          jsonb_typeof(d->'content_bytes')='number' AND d->>'content_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(d->'external_content_bytes')='number' AND d->>'external_content_bytes' ~ '^[0-9]{1,12}$'
          AND jsonb_typeof(d->'read_tasks')='array' AND jsonb_typeof(d->'read_sessions')='array'
          AND (NOT (d ? 'l1') OR (
            d->>'kind'='L1' AND d->>'level'='L1'
            AND d->'l1'->>'result' IN ('history','rules_only','unchanged')
            AND jsonb_typeof(d->'l1'->'full_bytes')='number' AND d->'l1'->>'full_bytes' ~ '^[1-9][0-9]{0,11}$'
            AND jsonb_typeof(d->'l1'->'history_saved_bytes')='number' AND d->'l1'->>'history_saved_bytes' ~ '^[0-9]{1,12}$'
            AND jsonb_typeof(d->'l1'->'rules_saved_bytes')='number' AND d->'l1'->>'rules_saved_bytes' ~ '^[0-9]{1,12}$'
          ))
        )
      ), parsed AS (
        SELECT session_id,created_at,d->>'kind' AS kind,d->>'level' AS level,
          (d->>'bytes')::bigint AS bytes,(d->>'other_task_bytes')::bigint AS task_bytes,
          (d->>'other_session_bytes')::bigint AS session_bytes,
          legacy,
          CASE WHEN NOT legacy THEN d->'l1' END AS bootstrap,
          CASE WHEN NOT legacy THEN (d->>'content_bytes')::bigint ELSE 0 END AS content_bytes,
          CASE WHEN NOT legacy THEN (d->>'external_content_bytes')::bigint ELSE 0 END AS external_bytes,
          CASE WHEN NOT legacy THEN d->'read_tasks' ELSE '[]'::jsonb END AS read_tasks,
          CASE WHEN NOT legacy THEN d->'read_sessions' ELSE '[]'::jsonb END AS read_sessions,
          d->'other_tasks' AS other_tasks,d->'other_sessions' AS other_sessions
        FROM valid
      ), measured AS MATERIALIZED (
        SELECT * FROM parsed WHERE task_bytes <= bytes AND session_bytes <= bytes
          AND content_bytes <= bytes AND external_bytes <= content_bytes
          AND (kind IN ('detail','history') OR content_bytes=0)
          AND (bootstrap IS NULL OR (bootstrap->>'full_bytes')::bigint
            = bytes+(bootstrap->>'history_saved_bytes')::bigint+(bootstrap->>'rules_saved_bytes')::bigint)
          -- Zero is measured only for an explicitly empty, reference-free
          -- unchanged L1 check. Legacy rows have no validated bootstrap.
          AND ((bytes>0 AND (bootstrap->'no_content' IS NULL OR bootstrap->'no_content'='false'::jsonb))
            OR (bytes=0 AND kind='L1' AND level='L1' AND bootstrap->>'result'='unchanged'
              AND bootstrap->'no_content'='true'::jsonb AND (bootstrap->>'history_saved_bytes')::bigint>0
              AND other_tasks='[]'::jsonb AND other_sessions='[]'::jsonb
              AND read_tasks='[]'::jsonb AND read_sessions='[]'::jsonb))
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(other_tasks || other_sessions || read_tasks || read_sessions) ref
            WHERE jsonb_typeof(ref.value)<>'string' OR ref.value='""'::jsonb
          )
      ), l1 AS (
        SELECT count(*) AS requests,sum(bytes) AS bytes,
          count(*) FILTER (WHERE bootstrap->>'result'='history') AS history,
          max(created_at) FILTER (WHERE bootstrap->>'result'='history') AS last_history_at,
          count(*) FILTER (WHERE bootstrap->>'result'='rules_only') AS rules_only,
          count(*) FILTER (WHERE bootstrap->>'result'='unchanged') AS unchanged,
          sum((bootstrap->>'full_bytes')::bigint) AS full_bytes,
          sum((bootstrap->>'history_saved_bytes')::bigint) AS history_saved_bytes,
          sum((bootstrap->>'rules_saved_bytes')::bigint) AS rules_saved_bytes
        FROM measured WHERE bootstrap IS NOT NULL HAVING count(*)>0
      ), targets AS (
        SELECT DISTINCT session_id,t.id
        FROM measured CROSS JOIN LATERAL jsonb_array_elements_text(other_tasks) t(id)
      ), reads AS (
        SELECT * FROM measured WHERE external_bytes>0
      ), task_widths AS (
        SELECT session_id,count(DISTINCT t.id) AS read_tasks
        FROM reads CROSS JOIN LATERAL jsonb_array_elements_text(read_tasks) t(id) GROUP BY session_id
      ), session_widths AS (
        SELECT session_id,count(DISTINCT s.id) AS read_sessions
        FROM reads CROSS JOIN LATERAL jsonb_array_elements_text(read_sessions) s(id) GROUP BY session_id
      ), totals AS (
        SELECT session_id,count(*) AS requests,sum(bytes) AS bytes,
          sum(task_bytes) AS task_bytes,sum(session_bytes) AS session_bytes,
          count(*) FILTER (WHERE legacy) AS legacy_requests,
          count(*) FILTER (WHERE content_bytes>0) AS content_reads,
          max(created_at) FILTER (WHERE external_bytes>0) AS last_external_at,
          sum(content_bytes) AS content_bytes, sum(external_bytes) AS external_bytes
        FROM measured GROUP BY session_id
      ), signals AS (
        SELECT totals.*,coalesce(read_tasks,0) AS read_tasks,coalesce(read_sessions,0) AS read_sessions,
          coalesce(read_tasks,0)>=${thresholds.otherTasks} OR coalesce(read_sessions,0)>=${thresholds.otherSessions} AS breadth,
          external_bytes>=${thresholds.otherTaskBytes} AS volume,
          content_bytes>=${thresholds.shareMinimumBytes} AND external_bytes*100>=content_bytes*${thresholds.sharePercent} AS share
        FROM totals LEFT JOIN task_widths USING (session_id) LEFT JOIN session_widths USING (session_id)
      ), kinds AS (
        SELECT kind,count(*) AS requests,sum(bytes) AS bytes FROM measured GROUP BY kind
      ), levels AS (
        SELECT level,count(*) AS requests,sum(bytes) AS bytes FROM measured GROUP BY level
      )
      SELECT jsonb_build_object(
        'requests',coalesce(sum(requests),0),'bytes',coalesce(sum(bytes),0),
        'legacy_requests',coalesce(sum(legacy_requests),0),'l1',(SELECT to_jsonb(l1) FROM l1),
        'content_sessions',count(*) FILTER (WHERE content_reads>0),
        'content_reads',coalesce(sum(content_reads),0),'content_bytes',coalesce(sum(content_bytes),0),
        'external_content_bytes',coalesce(sum(external_bytes),0),
        'other_task_bytes',coalesce(sum(task_bytes),0),'other_session_bytes',coalesce(sum(session_bytes),0),
        'other_tasks',(SELECT count(DISTINCT id) FROM targets),
        'other_sessions',(SELECT count(DISTINCT i.id) FROM measured
          CROSS JOIN LATERAL jsonb_array_elements_text(other_sessions) i(id)),
        'home_sessions',count(*),'warning_sessions',count(*) FILTER (WHERE breadth OR volume OR share),
        'breadth',bool_or(breadth),'volume',bool_or(volume),'share',bool_or(share),
        'by_kind',coalesce((SELECT jsonb_agg(k ORDER BY kind) FROM kinds k),'[]'::jsonb),
        'by_level',coalesce((SELECT jsonb_agg(l ORDER BY level) FROM levels l),'[]'::jsonb)
        ${warnings}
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
