import { sql, type SQL } from 'drizzle-orm';
import type { StatsOverview } from '../stats-overview';

function timing(sample: SQL) {
  const measured = sql`${sample} AND state='complete' AND duration_ms IS NOT NULL`;
  return sql`jsonb_build_object(
    'reported', count(*) FILTER (WHERE ${sample}),
    'count', count(*) FILTER (WHERE ${measured}),
    'p50_ms', percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE ${measured}),
    'p95_ms', percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE ${measured}))`;
}

// Use the overview's owner-filtered snapshot and message-anchor checks. A
// session contributes exactly one row of interval unions, independent of how
// many events it recorded. A duration with no placement can still describe
// a completed turn, but cannot fill a gap in the timeline.
export function efficiencyReport(days: StatsOverview['days']) {
  return sql`
    , efficiency_rows AS (
      SELECT session_id, kind, state, lane, coalesce(reported_ms, hi-lo)::float8 AS duration_ms,
        input_tokens, cached_tokens, output_tokens,
        coalesce(input_tokens, cached_tokens, output_tokens, reasoning_tokens, total_tokens) IS NOT NULL AS has_usage,
        NULL::float8 AS timed_ms, NULL::float8 AS wait_ms, NULL::float8 AS elapsed_ms, NULL::float8 AS unmeasured_ms
      FROM observations WHERE kind IN ('round','tool','model','message')
      UNION ALL
      SELECT id, 'session', NULL, NULL, NULL, NULL, NULL, NULL, false, timed_ms, wait_ms, elapsed_ms, unmeasured_ms
      FROM per_session
    ), efficiency_samples AS (
      SELECT e.*, c.project_id, c.project_name,
        c.last_active >= now() - ${days}::int * interval '12 hours' AS recent,
        cached_tokens <= input_tokens AS paired,
        cached_tokens <= input_tokens AND output_tokens IS NOT NULL AS complete_usage,
        kind IN ('tool','model') AS operation,
        kind IN ('tool','model') AND state IN ('complete','failed') AS known,
        lane='compaction' AND state='complete' AS compacted
      FROM efficiency_rows e JOIN cohort c ON c.id=e.session_id
    ), efficiency_groups AS (
      SELECT project_id, recent, min(project_name) AS name, jsonb_build_object(
        'sessions', count(*) FILTER (WHERE kind='session'),
        'usage_events', count(*) FILTER (WHERE has_usage),
        'cache', jsonb_build_object(
          'count', count(*) FILTER (WHERE paired),
          'input', sum(input_tokens) FILTER (WHERE paired),
          'cached', sum(cached_tokens) FILTER (WHERE paired)),
        'output', jsonb_build_object('count', count(output_tokens), 'tokens', sum(output_tokens)),
        'complete', jsonb_build_object(
          'count', count(*) FILTER (WHERE complete_usage),
          'fresh', sum(input_tokens-cached_tokens) FILTER (WHERE complete_usage),
          'cached', sum(cached_tokens) FILTER (WHERE complete_usage),
          'output', sum(output_tokens) FILTER (WHERE complete_usage)),
        'turns', ${timing(sql`kind='round'`)},
        'ttft', ${timing(sql`lane='turn_ttft'`)},
        'failures', jsonb_build_object(
          'count', CASE WHEN bool_or(known) THEN count(*) FILTER (WHERE operation AND state='failed') END,
          'known', count(*) FILTER (WHERE known), 'reported', count(*) FILTER (WHERE operation)),
        'compactions', jsonb_build_object(
          'count', nullif(count(*) FILTER (WHERE compacted),0),
          'sessions', count(DISTINCT session_id) FILTER (WHERE compacted)),
        'waiting', jsonb_build_object(
          'count', count(*) FILTER (WHERE wait_ms IS NOT NULL AND timed_ms IS NOT NULL),
          'timed_ms', sum(timed_ms) FILTER (WHERE wait_ms IS NOT NULL),
          'wait_ms', sum(wait_ms) FILTER (WHERE timed_ms IS NOT NULL)),
        'coverage', jsonb_build_object('count', count(elapsed_ms),
          'elapsed_ms', sum(elapsed_ms), 'unmeasured_ms', sum(unmeasured_ms))
      ) AS metrics FROM efficiency_samples
      GROUP BY GROUPING SETS ((), (project_id, recent))
    ), efficiency_projects AS (
      SELECT project_id AS id, coalesce(min(name),'Unassigned') AS name,
        (jsonb_agg(metrics) FILTER (WHERE NOT recent))->0 AS earlier,
        (jsonb_agg(metrics) FILTER (WHERE recent))->0 AS recent
      FROM efficiency_groups WHERE recent IS NOT NULL GROUP BY project_id
    ), efficiency AS (
      SELECT jsonb_build_object(
        'overall', (SELECT metrics FROM efficiency_groups WHERE recent IS NULL),
        'projects', coalesce((SELECT jsonb_agg(p ORDER BY name,id) FROM efficiency_projects p),'[]')
      ) AS result
    )`;
}
