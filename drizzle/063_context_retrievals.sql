-- Keep all writer bindings and receipts out of the general event stream.
-- Only content-bearing responses have an acknowledgement handle. The plugin
-- must independently prove the same live writer before it can report receipt.
CREATE TABLE IF NOT EXISTS context_retrievals (
  event_id text PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  instance_id text NOT NULL,
  run_id text NOT NULL,
  home_hash text NOT NULL CHECK (home_hash ~ '^[a-f0-9]{64}$'),
  receipt uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  rule_digest text CHECK (rule_digest ~ '^[a-f0-9]{64}$'),
  received_at timestamptz,
  method text CHECK (method IN ('hook','read')),
  definition_included boolean NOT NULL DEFAULT false,
  history_included boolean NOT NULL DEFAULT false,
  rules_included boolean NOT NULL DEFAULT false,
  feedback text CHECK (feedback IN ('useful','not_useful')),
  feedback_at timestamptz,
  CHECK ((method IS NULL) = (received_at IS NULL)),
  CHECK (NOT rules_included OR (rule_digest IS NOT NULL AND received_at IS NOT NULL)),
  CHECK ((feedback_at IS NULL) = (feedback IS NULL)),
  CHECK (feedback IS NULL OR received_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS context_retrievals_by_session ON context_retrievals(owner_id,session_id,task_id);
CREATE INDEX IF NOT EXISTS context_retrievals_by_rule ON context_retrievals(owner_id,rule_digest,session_id,task_id)
  WHERE rules_included;
-- A judgement about a response must never be copied to all its rules.
CREATE TABLE IF NOT EXISTS context_rule_feedback (
  event_id text NOT NULL REFERENCES context_retrievals(event_id) ON DELETE CASCADE,
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-f0-9]{64}$'),
  feedback text NOT NULL CHECK (feedback IN ('useful','not_useful')),
  feedback_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id,rule_key)
);
CREATE INDEX IF NOT EXISTS rule_deliveries_by_project ON rule_deliveries(owner_id,project_id,task_id,digest);
CREATE INDEX IF NOT EXISTS rule_decisions_by_node ON rule_task_decisions(owner_id,node_id,task_id,decided_at);
INSERT INTO schema_migrations(version,checksum) VALUES ('063_context_retrievals','context_retrievals_v1')
  ON CONFLICT DO NOTHING;
