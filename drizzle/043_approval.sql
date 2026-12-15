-- An inbox entry and its bounded, append-only revision log change together.
-- Removing a session permanently must remove its private decision material.
CREATE TABLE IF NOT EXISTS approval_questions (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_id text NOT NULL,
  project_id text,
  instance_id text NOT NULL,
  device_id text NOT NULL,
  agent text NOT NULL,
  native_id text NOT NULL,
  run_id text NOT NULL,
  grant_created_at timestamptz NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 32),
  state text NOT NULL CHECK (state IN ('open','clarification','answered','claimed','consumed','local','cancelled')),
  can_clarify boolean NOT NULL,
  request_hash text NOT NULL,
  question jsonb NOT NULL,
  clarification text,
  decision jsonb,
  history jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS approval_owner_idx ON approval_questions(owner_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS approval_session_idx ON approval_questions(session_id);
CREATE TABLE IF NOT EXISTS approval_previews (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  selection_hash text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes'
);
CREATE INDEX IF NOT EXISTS approval_preview_expiry_idx ON approval_previews(expires_at);

-- A move away and back cannot restore authority over an earlier question.
CREATE OR REPLACE FUNCTION pcp_fence_approvals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE approval_questions SET state='cancelled',updated_at=clock_timestamp(),
    history=history || jsonb_build_array(jsonb_build_object('action','cancelled','actor','system',
      'text','Session binding changed','at',clock_timestamp(),'revision',revision))
  WHERE session_id=OLD.id AND state IN ('open','clarification','answered','claimed');
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_fence_approval_binding
  AFTER UPDATE OF owner_user_id,task_id,project_id,archived,mode,class ON sessions
  FOR EACH ROW WHEN ((OLD.owner_user_id,OLD.task_id,OLD.project_id,OLD.archived,OLD.mode,OLD.class)
    IS DISTINCT FROM (NEW.owner_user_id,NEW.task_id,NEW.project_id,NEW.archived,NEW.mode,NEW.class))
  EXECUTE FUNCTION pcp_fence_approvals();

INSERT INTO schema_migrations(version,checksum) VALUES('043_approval','approval_inbox_v1') ON CONFLICT DO NOTHING;
