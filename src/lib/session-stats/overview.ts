import { sql } from 'drizzle-orm';
import { decisionWaitsBySession } from '../approval/decision-waits';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import { visibleSessionsFilter } from '../session-access';
import { LifecycleError, type LifecycleTx } from '../session-writer-lock';
import type { Lane } from '../stats/activity.mjs';
import type { ActionInsight, SessionInsight, StatsOverview } from '../stats-overview';
import type { UiActor } from '../ui-auth';

const limit = 40;
type Personal = Extract<UiActor, {kind: 'user'}>;
type Recent = {id: string; title: string; last_active: string};
type Totals = {
  session_id: string; lane: Lane | null; count: number; timed: number;
  elapsed_ms: number | null; duration_ms: number | null; wait_ms: number | null;
  tools: number | null; failures: number | null; retries: number | null;
  input: number | null; output: number | null; cached: number | null;
  reasoning: number | null; total: number | null;
};

// Keep board and telemetry reads in the same snapshot as the owner check.
// An admin's broad session visibility and linked identities never expand it.
export async function readStatsOverview(actor: Personal, cookieHash: string, days: StatsOverview['days'])
  : Promise<StatsOverview | {disabled: true}> {
  return db.transaction(async tx => {
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    const [owner] = await tx.execute<{permitted: boolean; enabled: boolean}>(sql`
      SELECT ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::jsonb)` : sql`true`} AS permitted,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS enabled
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${actor.userId} AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()`);
    if (!owner) throw new LifecycleError('SESSION_EXPIRED', 401);
    if (!owner.permitted) throw new LifecycleError('FORBIDDEN', 403);
    if (!owner.enabled || !componentAvailable('contextstats')) return {disabled: true as const};

    const recent = await tx.execute<Recent>(sql`
      SELECT id, title, greatest(created_at, last_message_at) AS last_active
      FROM sessions WHERE owner_user_id=${actor.userId} AND NOT archived AND class<>'group'
        AND (${visibleSessionsFilter(actor) ?? sql`true`})
        AND greatest(created_at, last_message_at) BETWEEN
          now()-${days}::integer * interval '24 hours' AND now()
      ORDER BY last_active DESC, id LIMIT ${limit + 1}`);
    const selected = recent.slice(0, limit);
    const rows = selected.length ? await aggregate(tx, actor, cookieHash, selected.map(s => s.id)) : [];
    const totals = new Map<string, Totals>();
    const lanes = new Map<Lane, ActionInsight>();
    for (const row of rows) {
      if (!row.lane) {
        totals.set(row.session_id, row);
        continue;
      }
      // Simultaneous actions in different sessions have independent clocks.
      const lane: ActionInsight = lanes.get(row.lane) ?? {lane: row.lane, count: 0, timed: 0, duration_ms: null};
      lane.count += row.count;
      lane.timed += row.timed;
      if (row.duration_ms !== null) lane.duration_ms = (lane.duration_ms ?? 0) + row.duration_ms;
      lanes.set(row.lane, lane);
    }
    const sessions = selected.map(s => insight(s, totals.get(s.id)));
    const actions = [...lanes.values()].sort((a,b) =>
      (b.duration_ms ?? -1) - (a.duration_ms ?? -1) || b.count - a.count || a.lane.localeCompare(b.lane));
    return {days, limit, has_more: recent.length > limit, sessions, actions};
  }, {isolationLevel: 'repeatable read', accessMode: 'read only'});
}

function insight(session: Recent, row?: Totals): SessionInsight {
  const elapsed_ms = row?.elapsed_ms ?? null;
  return {
    id: session.id, title: session.title, last_active: new Date(session.last_active).toISOString(),
    elapsed_ms, timed_ms: row?.duration_ms ?? null, wait_ms: row?.wait_ms ?? null,
    unmeasured_ms: elapsed_ms === null ? null : elapsed_ms - (row?.duration_ms ?? 0),
    tools: row?.tools ?? null, failures: row?.failures ?? null, retries: row?.retries ?? null,
    usage: {
      input: row?.input ?? null, output: row?.output ?? null, cached: row?.cached ?? null,
      reasoning: row?.reasoning ?? null, total: row?.total ?? null,
    },
  };
}

/** The selected session IDs came from this same read-only transaction.
 * Return one summary and at most one row per action lane per session.
 * Never select transcript content, event keys or user-supplied tool text. */
async function aggregate(tx: LifecycleTx, actor: Personal, cookieHash: string, ids: string[]) {
  const board = await decisionWaitsBySession(actor, cookieHash, ids, tx);
  const decisions = [...board].flatMap(([session_id, waits]) => waits.map(w => ({session_id, ...w})));
  return tx.execute<Totals>(sql`
    WITH observations AS (
      SELECT s.session_id, s.kind, s.state,
        CASE
          WHEN s.kind='round' THEN NULL
          WHEN s.kind='message' THEN 'messages'
          WHEN s.action IS NOT NULL THEN s.action
          WHEN s.kind='model' THEN 'model'
          WHEN s.tool IN ('read_file','list_dir') THEN 'read'
          WHEN s.tool='apply_patch' THEN 'edit'
          WHEN s.tool='exec_command' THEN 'command'
          WHEN s.tool='write_stdin' THEN 'command_io'
          WHEN s.tool='plan' THEN 'planning'
          WHEN s.tool IN ('search','web','browser','mcp','agent','approval','image') THEN s.tool
          ELSE 'other' END AS lane,
        coalesce(s.start_ms, CASE WHEN s.end_ms-s.duration_ms >= 946684800000
          THEN s.end_ms-s.duration_ms END) AS lo,
        coalesce(s.end_ms, CASE WHEN s.start_ms+s.duration_ms <= 4102444800000
          THEN s.start_ms+s.duration_ms END) AS hi,
        s.input_tokens, s.output_tokens, s.cached_tokens, s.reasoning_tokens,
        coalesce(s.total_tokens::bigint, s.input_tokens::bigint + s.output_tokens) AS total_tokens
      FROM session_stats s JOIN messages m ON m.id=s.message_id AND m.session_id=s.session_id
      WHERE s.session_id IN (${sql.join(ids.map(id => sql`${id}`), sql`,`)})
        AND (m.external_message_id=s.message_key OR
          (m.external_message_id IS NULL AND EXISTS (
            SELECT 1 FROM message_sync_keys k WHERE k.session_id=m.session_id
              AND k.message_id=m.id AND k.external_id=s.message_key)))
      UNION ALL
      SELECT session_id, 'decision', 'complete', 'decision', start_ms, end_ms, NULL, NULL, NULL, NULL, NULL
      FROM jsonb_to_recordset(${JSON.stringify(decisions)}::text::jsonb)
        AS d(session_id text, start_ms bigint, end_ms bigint)
    ), measured AS (
      SELECT *,
        -- A parent turn establishes bounds but cannot explain activity.
        -- A single timestamp is a marker. Only a placed interval can be timed.
        CASE WHEN lane IS NOT NULL AND lo IS NOT NULL AND hi IS NOT NULL
          THEN int8range(lo, hi, '[)') END AS span,
        lane IN ('turn_ttft','model_wait','queue','api_retry','command_poll',
          'agent_wait','user_wait','decision','sleep') AS waiting
      FROM observations
    ), grouped AS (
      SELECT session_id, lane, count(*)::int AS count, count(span)::int AS timed,
        min(coalesce(lo,hi)) AS earliest, max(coalesce(hi,lo)) AS latest,
        range_agg(span) AS spans,
        range_agg(span) FILTER (WHERE waiting) AS waits,
        count(span) FILTER (WHERE waiting) AS timed_waits,
        -- A message, a parent turn or an Approval interval alone tells us
        -- nothing about tool calls or failed operations. Retry telemetry
        -- is optional even when the client reports other operations.
        nullif(count(*) FILTER (WHERE kind='tool'), 0)::int AS tools,
        CASE WHEN bool_or(kind IN ('model','tool')) THEN
          (count(*) FILTER (WHERE state='failed' AND kind IN ('model','tool')))::int END AS failures,
        nullif(count(*) FILTER (WHERE lane='api_retry'), 0)::int AS retries,
        sum(input_tokens)::float8 AS input, sum(output_tokens)::float8 AS output,
        sum(cached_tokens)::float8 AS cached, sum(reasoning_tokens)::float8 AS reasoning,
        sum(total_tokens)::float8 AS total
      FROM measured GROUP BY GROUPING SETS ((session_id), (session_id,lane))
      HAVING grouping(lane)=1 OR lane IS NOT NULL
    )
    SELECT session_id, lane, count, timed, tools, failures, retries, input, output, cached, reasoning, total,
      CASE WHEN latest>earliest OR timed>0 THEN (latest-earliest)::float8 END AS elapsed_ms,
      CASE WHEN timed>0 THEN coalesce(
        (SELECT sum(upper(r)-lower(r))::float8 FROM unnest(spans) AS parts(r)), 0) END AS duration_ms,
      CASE WHEN timed_waits>0 THEN coalesce(
        (SELECT sum(upper(r)-lower(r))::float8 FROM unnest(waits) AS parts(r)), 0) END AS wait_ms
    FROM grouped`);
}
