-- Keep existing event keys, anchors and counters. The receiving contract
-- validates every tool name, command label and public URL before storage.
ALTER TABLE session_stats ADD COLUMN IF NOT EXISTS detail jsonb;
ALTER TABLE session_stats DROP CONSTRAINT IF EXISTS session_stats_timing_action;
ALTER TABLE session_stats ADD CONSTRAINT session_stats_timing_action CHECK (
      action IS NULL OR
      (kind = 'tool' AND (
        (action = 'agent_wait' AND tool = 'agent') OR
        (action = 'command_poll' AND tool = 'write_stdin') OR
        (action = 'user_wait' AND tool = 'approval') OR
        (action = 'sleep' AND tool = 'other' AND state = 'complete' AND start_ms IS NOT NULL AND end_ms IS NOT NULL)
      )) OR
      (kind = 'model' AND action = 'response_elapsed' AND
        start_ms IS NOT NULL AND end_ms IS NOT NULL) OR
      (kind = 'model' AND action = 'tool_to_response' AND start_ms IS NOT NULL AND end_ms IS NOT NULL
        AND num_nonnulls(input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens) = 0) OR
      (kind = 'model' AND action IN (
        'model_wait', 'turn_ttft', 'api_retry', 'streaming', 'queue', 'compaction', 'idle'
      ) AND num_nonnulls(input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens) = 0
        AND (num_nonnulls(start_ms, end_ms, duration_ms) >= 2 OR
          (action = 'compaction' AND state = 'complete' AND end_ms IS NOT NULL)))
    );

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'session_stats'::regclass
      AND conname = 'session_stats_detail_shape') THEN
    ALTER TABLE session_stats ADD CONSTRAINT session_stats_detail_shape CHECK (
      detail IS NULL OR (
        kind = 'tool' AND jsonb_typeof(detail) = 'object' AND detail ? 'name'
        AND jsonb_typeof(detail->'name') = 'string' AND length(detail->>'name') BETWEEN 1 AND 64
        AND detail - 'name' - 'commands' - 'sources' = '{}'::jsonb
        AND (NOT detail ? 'commands' OR (jsonb_typeof(detail->'commands') = 'array'
          AND jsonb_array_length(detail->'commands') BETWEEN 1 AND 6))
        AND (NOT detail ? 'sources' OR (tool = 'web' AND jsonb_typeof(detail->'sources') = 'array'
          AND jsonb_array_length(detail->'sources') BETWEEN 1 AND 4))
        AND octet_length(detail::text) <= 4096
      )
    );
  END IF;
END $$;

INSERT INTO schema_migrations(version,checksum)
  VALUES('055_session_stats_details','session_stats_details_v1') ON CONFLICT DO NOTHING;
