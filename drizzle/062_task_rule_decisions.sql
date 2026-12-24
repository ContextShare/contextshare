-- Keep version history and body digests intact. Give existing revisions an
-- explicit condition derived from their existing scope, without preapproval.
ALTER TABLE rule_revisions ADD COLUMN IF NOT EXISTS applicability text
  CHECK (char_length(btrim(applicability)) BETWEEN 1 AND 1000 AND applicability ~ '[^[:space:]]');
UPDATE rule_revisions v SET applicability = CASE
  WHEN n.kind <> 'addition' THEN 'When working in the repository scope of this Git mirror.'
  WHEN v.paths <> '[]'::jsonb THEN 'When the task changes files matching the listed paths.'
  WHEN n.task_id IS NOT NULL THEN 'When the task involves the work described by this task rule or its subtasks.'
  ELSE 'When the task involves work in this project.'
END FROM rule_nodes n WHERE n.id=v.node_id AND v.applicability IS NULL;
ALTER TABLE rule_revisions ALTER COLUMN applicability SET NOT NULL;

-- The source session is attribution only. Ending it or deleting it cannot
-- reset another writer's decision. A new task brief or revision has a new key.
CREATE TABLE IF NOT EXISTS rule_task_decisions (
  owner_id text NOT NULL,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  node_id uuid NOT NULL,
  revision integer NOT NULL,
  scope_hash text NOT NULL CHECK (scope_hash ~ '^[a-f0-9]{64}$'),
  applies boolean NOT NULL,
  decided_by text REFERENCES sessions(id) ON DELETE SET NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id,task_id,node_id,revision,scope_hash),
  FOREIGN KEY (owner_id,node_id) REFERENCES rule_nodes(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY (node_id,revision) REFERENCES rule_revisions(node_id,revision) ON DELETE CASCADE
);

-- Only the signed-in owner can approve an exception. Retain withdrawn or
-- expired entries for review and never fall back to a superseded approval.
CREATE TABLE IF NOT EXISTS rule_session_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  task_id text NOT NULL,
  node_id uuid NOT NULL,
  revision integer NOT NULL,
  scope_hash text NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  applies boolean NOT NULL,
  rationale text NOT NULL CHECK (char_length(btrim(rationale)) BETWEEN 1 AND 500),
  approved_by text NOT NULL CHECK (approved_by=owner_id),
  approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at>approved_at AND expires_at<=approved_at+interval '24 hours'),
  revoked_at timestamptz,
  FOREIGN KEY (owner_id,task_id,node_id,revision,scope_hash)
    REFERENCES rule_task_decisions ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS rule_session_current
  ON rule_session_overrides(owner_id,task_id,node_id,session_id) WHERE revoked_at IS NULL;
CREATE OR REPLACE FUNCTION pcp_end_rule_overrides() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE rule_session_overrides SET revoked_at=clock_timestamp()
    WHERE session_id=OLD.id AND revoked_at IS NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_end_rule_overrides AFTER UPDATE OF task_id,owner_user_id,archived,mode,class
  ON sessions FOR EACH ROW WHEN (
    OLD.task_id IS DISTINCT FROM NEW.task_id OR OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id OR
    NEW.archived OR NEW.mode='locked' OR NEW.class='group')
  EXECUTE FUNCTION pcp_end_rule_overrides();

INSERT INTO schema_migrations(version,checksum) VALUES ('062_task_rule_decisions','task_rule_decisions_v1')
  ON CONFLICT DO NOTHING;
