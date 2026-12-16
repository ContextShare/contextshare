-- Optional timing detail on existing, verified event rows. Legacy uploads
-- (including counters) and existing projections leave action NULL.
ALTER TABLE session_stats ADD COLUMN IF NOT EXISTS action text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'session_stats'::regclass AND conname = 'session_stats_timing_action') THEN
    ALTER TABLE session_stats ADD CONSTRAINT session_stats_timing_action CHECK (
      action IS NULL OR
      (kind = 'tool' AND (
        (action = 'agent_wait' AND tool = 'agent') OR
        (action = 'command_poll' AND tool = 'write_stdin') OR
        (action = 'user_wait' AND tool = 'approval') OR
        (action = 'sleep' AND tool = 'other' AND state = 'complete' AND start_ms IS NOT NULL AND end_ms IS NOT NULL)
      )) OR
      (kind = 'model' AND action IN (
        'model_wait', 'turn_ttft', 'api_retry', 'streaming', 'queue', 'compaction', 'idle'
      ) AND num_nonnulls(input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens) = 0
        AND (num_nonnulls(start_ms, end_ms, duration_ms) >= 2 OR
          (action = 'compaction' AND state = 'complete' AND end_ms IS NOT NULL)))
    );
  END IF;
END $$;

INSERT INTO schema_migrations(version,checksum)
  VALUES('048_session_stats_timing','session_stats_timing_v1') ON CONFLICT DO NOTHING;
