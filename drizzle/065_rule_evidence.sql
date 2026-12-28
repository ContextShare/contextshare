-- A private account default has no project or task binding. The reserved
-- repository label never creates a project, workspace or launch permission.
ALTER TABLE rule_nodes ALTER COLUMN project_id DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='rule_nodes'::regclass
    AND conname='rule_nodes_account_scope') THEN
    ALTER TABLE rule_nodes ADD CONSTRAINT rule_nodes_account_scope CHECK (
      (project_id IS NOT NULL AND repository<>'pcp:global') OR
      (project_id IS NULL AND repository='pcp:global' AND task_id IS NULL AND kind='addition'));
  END IF;
END $$;

-- Retain the same upsert key for ordinary projects and treat two NULL
-- project IDs as one account scope. Install uniqueness before retiring the
-- old primary key so an upgrade cannot create a gap in deduplication.
CREATE UNIQUE INDEX IF NOT EXISTS rule_deliveries_identity
  ON rule_deliveries(owner_id,session_id,task_id,project_id,digest) NULLS NOT DISTINCT;
ALTER TABLE rule_deliveries DROP CONSTRAINT IF EXISTS rule_deliveries_pkey;
ALTER TABLE rule_deliveries ALTER COLUMN project_id DROP NOT NULL;

-- A source-derived draft keeps its citation through publication and future
-- edits. A citation records the source digest, independent of the edited body.
ALTER TABLE rule_revisions ADD COLUMN IF NOT EXISTS citation jsonb
  CHECK (citation IS NULL OR (state<>'mirror' AND jsonb_typeof(citation)='object'));
CREATE TABLE IF NOT EXISTS rule_source_scans (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository text NOT NULL,
  status text NOT NULL CHECK (status IN ('checked','workspace','unavailable')),
  head text CHECK (head ~ '^[a-f0-9]{40}([a-f0-9]{24})?$'),
  files jsonb NOT NULL CHECK (jsonb_typeof(files)='array' AND jsonb_array_length(files)<=256),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status='checked')=(head IS NOT NULL)),
  PRIMARY KEY(owner_id,project_id,repository)
);

-- The original task choice is shared. Each session can separately report
-- the observed condition without taking credit for another session's work.
CREATE TABLE IF NOT EXISTS rule_condition_checks (
  owner_id text NOT NULL,
  task_id text NOT NULL,
  node_id uuid NOT NULL,
  revision integer NOT NULL,
  scope_hash text NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  evidence text NOT NULL CHECK (char_length(btrim(evidence)) BETWEEN 1 AND 500),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner_id,task_id,node_id,revision,scope_hash,session_id),
  FOREIGN KEY(owner_id,task_id,node_id,revision,scope_hash)
    REFERENCES rule_task_decisions ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS rule_checks_by_session ON rule_condition_checks(owner_id,session_id,task_id);

-- A receipt proves the exact writer and included body. A follow-through
-- report is self-attestation and cannot be inferred from a read or rating.
CREATE TABLE IF NOT EXISTS rule_application_reports (
  event_id text NOT NULL REFERENCES context_retrievals(event_id) ON DELETE CASCADE,
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-f0-9]{64}$'),
  applied boolean NOT NULL,
  evidence text NOT NULL CHECK (char_length(btrim(evidence)) BETWEEN 1 AND 500),
  reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(event_id,rule_key)
);
INSERT INTO schema_migrations(version,checksum) VALUES ('065_rule_evidence','rule_evidence_v1')
  ON CONFLICT DO NOTHING;
