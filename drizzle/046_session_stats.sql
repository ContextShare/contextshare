-- A re-enrolled device or a replacement writer must verify its own snapshot.
-- Existing verified receipts stay valid for ordinary transcript operations.
ALTER TABLE sync_receipts ADD COLUMN IF NOT EXISTS stats_instance_id text;
ALTER TABLE sync_receipts ADD COLUMN IF NOT EXISTS stats_run_id text;

-- Keep only closed-enum metadata and counters. No transcript, tool parameters,
-- response body, token credentials, or provider identifiers are stored here.
CREATE TABLE IF NOT EXISTS session_stats (
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  event_key text COLLATE "C" NOT NULL CHECK (event_key ~ '^[0-9a-f]{64}$'),
  message_id text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  message_key text NOT NULL CHECK (message_key ~ '^[0-9a-f]{64}:[0-9]{1,135}$'),
  kind text NOT NULL CHECK (kind IN ('message', 'round', 'model', 'tool')),
  state text NOT NULL CHECK (state IN ('running', 'complete', 'failed', 'cancelled', 'unknown')),
  sequence integer NOT NULL CHECK (sequence >= 0),
  round_key text CHECK (round_key ~ '^[0-9a-f]{64}$'),
  start_ms bigint CHECK (start_ms BETWEEN 946684800000 AND 4102444800000),
  end_ms bigint CHECK (end_ms BETWEEN 946684800000 AND 4102444800000),
  duration_ms bigint CHECK (duration_ms BETWEEN 0 AND 2678400000),
  tool text CHECK (tool IN ('exec_command','write_stdin','apply_patch','read_file','list_dir',
    'search','web','browser','agent','approval','plan','mcp','image','other')),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  cached_tokens integer CHECK (cached_tokens >= 0),
  reasoning_tokens integer CHECK (reasoning_tokens >= 0),
  total_tokens integer CHECK (total_tokens >= 0),
  PRIMARY KEY (session_id, event_key),
  CHECK (kind <> 'round' OR round_key = event_key),
  CHECK ((kind = 'tool') = (tool IS NOT NULL)),
  CHECK (end_ms >= start_ms),
  CHECK (duration_ms = end_ms - start_ms),
  CHECK (kind IN ('message', 'model') OR
    num_nonnulls(input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens) = 0),
  CHECK (cached_tokens <= input_tokens),
  CHECK (reasoning_tokens <= output_tokens),
  CHECK (total_tokens = input_tokens::bigint + output_tokens)
);
CREATE INDEX IF NOT EXISTS session_stats_message_idx ON session_stats(message_id);
CREATE UNIQUE INDEX IF NOT EXISTS session_stats_message_once
  ON session_stats(session_id, message_id) WHERE kind = 'message';

INSERT INTO schema_migrations(version,checksum)
  VALUES('046_session_stats','session_stats_v1') ON CONFLICT DO NOTHING;
