import { sql } from 'drizzle-orm';
import { decisionWaitsBySession } from '../approval/decision-waits';
import { componentAvailable } from '../component-settings';
import { db } from '../db';
import { visibleSessionsFilter } from '../session-access';
import { LifecycleError } from '../session-writer-lock';
import type { StatsOverview, StatsPage } from '../stats-overview';
import type { UiActor } from '../ui-auth';
import { projectReport } from './report';

type Personal = Extract<UiActor, {kind: 'user'}>;
type Report = Omit<StatsOverview,'days' | 'limit' | 'order' | 'sort'>;

// Keep board and telemetry reads in the same snapshot as the owner check.
// An admin's broad session visibility and linked identities never expand it.
export async function readStatsOverview(actor: Personal, cookieHash: string, days: StatsOverview['days'], paging: StatsPage)
  : Promise<StatsOverview | {disabled: true}> {
  return db.transaction(async tx => {
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    const [owner] = await tx.execute<{permitted: boolean; enabled: boolean}>(sql`
      SELECT ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS permitted,
        u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb AS enabled
      FROM users u JOIN web_sessions w ON w.user_id=u.id
      WHERE u.id=${actor.userId} AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()`);
    if (!owner) throw new LifecycleError('SESSION_EXPIRED', 401);
    if (!owner.permitted) throw new LifecycleError('FORBIDDEN', 403);
    if (!owner.enabled || !componentAvailable('contextstats')) return {disabled: true as const};

    const cohort = sql`
      SELECT sessions.id, sessions.title, greatest(sessions.created_at,sessions.last_message_at) AS last_active,
        p.id AS project_id, p.display_name AS project_name
      FROM sessions LEFT JOIN projects p ON sessions.project_id=p.id AND NOT p.archived
      WHERE sessions.owner_user_id=${actor.userId} AND NOT sessions.archived AND sessions.class<>'group'
        AND (${visibleSessionsFilter(actor) ?? sql`true`})
        AND greatest(sessions.created_at,sessions.last_message_at) BETWEEN
          now()-${days}::integer * interval '24 hours' AND now()`;

    // Only request board history for eligible sessions with decisions, in
    // batches within the board's visibility limit. Include no question text.
    const asked = await tx.execute<{id: string}>(sql`
      SELECT c.id FROM (${cohort}) c WHERE EXISTS (
        SELECT 1 FROM approval_questions q WHERE q.owner_id=${actor.userId} AND q.session_id=c.id)`);
    const decisions: Array<{session_id: string; start_ms: number; end_ms: number}> = [];
    for (let i = 0; i < asked.length; i += 200) {
      const ids = asked.slice(i, i+200).map(s => s.id);
      const board = await decisionWaitsBySession(actor, cookieHash, ids, tx);
      for (const [session_id, waits] of board) for (const wait of waits) decisions.push({session_id, ...wait});
    }

    const [row] = await tx.execute<{report: Report}>(sql`
    WITH cohort AS (${cohort}), observations AS (
      SELECT s.session_id, s.kind, s.state, s.duration_ms AS reported_ms,
        to_timestamp(coalesce(s.end_ms,s.start_ms) / 1000.0) AS recorded,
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
      JOIN cohort c ON c.id=s.session_id
      WHERE (m.external_message_id=s.message_key OR
          (m.external_message_id IS NULL AND EXISTS (
            SELECT 1 FROM message_sync_keys k WHERE k.session_id=m.session_id
              AND k.message_id=m.id AND k.external_id=s.message_key)))
      UNION ALL
      SELECT session_id, 'decision', 'complete', NULL, NULL, 'decision', start_ms, end_ms, NULL, NULL, NULL, NULL, NULL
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
        -- Check the fields on each event before summing. Events in the
        -- same session can report different parts of the token breakdown.
        count(*) FILTER (WHERE total_tokens IS NULL AND
          coalesce(input_tokens,output_tokens,cached_tokens,reasoning_tokens) IS NOT NULL) AS missing_total,
        count(*) FILTER (WHERE total_tokens IS NOT NULL AND
          (input_tokens IS NULL OR output_tokens IS NULL)) AS total_without_pair,
        count(*) FILTER (WHERE input_tokens IS NOT NULL AND output_tokens IS NULL) AS input_without_output,
        count(*) FILTER (WHERE output_tokens IS NOT NULL AND input_tokens IS NULL) AS output_without_input,
        count(*) FILTER (WHERE cached_tokens IS NOT NULL AND input_tokens IS NULL) AS cached_without_input,
        count(*) FILTER (WHERE reasoning_tokens IS NOT NULL AND output_tokens IS NULL) AS reasoning_without_output,
        sum(input_tokens)::float8 AS input, sum(output_tokens)::float8 AS output,
        sum(cached_tokens)::float8 AS cached, sum(reasoning_tokens)::float8 AS reasoning,
        sum(total_tokens)::float8 AS total
      FROM measured GROUP BY GROUPING SETS ((session_id), (session_id,lane))
      HAVING grouping(lane)=1 OR lane IS NOT NULL
    ), totals AS (
    SELECT session_id, lane, count, timed, tools, failures, retries, input, output, cached, reasoning, total,
      missing_total, total_without_pair, input_without_output, output_without_input,
      cached_without_input, reasoning_without_output,
      CASE WHEN latest>earliest OR timed>0 THEN (latest-earliest)::float8 END AS elapsed_ms,
      CASE WHEN timed>0 THEN coalesce(
        (SELECT sum(upper(r)-lower(r))::float8 FROM unnest(spans) AS parts(r)), 0) END AS duration_ms,
      CASE WHEN timed_waits>0 THEN coalesce(
        (SELECT sum(upper(r)-lower(r))::float8 FROM unnest(waits) AS parts(r)), 0) END AS wait_ms
    FROM grouped)
    ${projectReport(days, paging)}`);
    return { days, limit: paging.limit, sort: paging.sort, order: paging.order, ...row.report };
  }, {isolationLevel: 'repeatable read', accessMode: 'read only'});
}
