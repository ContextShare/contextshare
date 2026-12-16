-- An owner verdict covers one evidence digest. Replacing or clearing it
-- appends another row. Permanent account/session erasure removes private data.
CREATE TABLE IF NOT EXISTS session_outcomes (
  id bigserial PRIMARY KEY,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id text,
  outcome text NOT NULL CHECK (outcome IN ('ready_for_review','done','terminated','clear')),
  evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[a-f0-9]{64}$'),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS session_outcomes_latest ON session_outcomes(session_id,owner_id,id DESC);

CREATE OR REPLACE FUNCTION pcp_guard_session_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' AND pg_trigger_depth()>1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Session outcomes are append-only' USING ERRCODE='55000';
END $$;
CREATE OR REPLACE TRIGGER pcp_guard_session_outcome
  BEFORE UPDATE OR DELETE ON session_outcomes FOR EACH ROW EXECUTE FUNCTION pcp_guard_session_outcome();

-- Reversible changes must not revive a verdict by restoring the old bytes.
-- New messages already change the transcript digest. Keep normal inserts,
-- heartbeats, sync acknowledgments and compaction summaries off this path.
CREATE TABLE IF NOT EXISTS session_health_revisions (
  session_id text PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  generation bigint NOT NULL DEFAULT 1,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION pcp_changed_session_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior text; current_id text;
BEGIN
  IF TG_TABLE_NAME='sessions' THEN
    current_id:=NEW.id;
  ELSE
    IF TG_OP<>'INSERT' THEN prior:=OLD.session_id; END IF;
    IF TG_OP<>'DELETE' THEN current_id:=NEW.session_id; END IF;
  END IF;
  INSERT INTO session_health_revisions(session_id)
    SELECT id FROM sessions WHERE id IN (prior,current_id) ORDER BY id
    ON CONFLICT(session_id) DO UPDATE SET generation=session_health_revisions.generation+1,
      changed_at=clock_timestamp();
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER pcp_health_binding
  AFTER UPDATE OF owner_user_id,task_id,project_id,class,archived,mode,external_key,agent_name,device_id ON sessions
  FOR EACH ROW WHEN ((OLD.owner_user_id,OLD.task_id,OLD.project_id,OLD.class,OLD.archived,OLD.mode,OLD.external_key,OLD.agent_name,OLD.device_id)
    IS DISTINCT FROM (NEW.owner_user_id,NEW.task_id,NEW.project_id,NEW.class,NEW.archived,NEW.mode,NEW.external_key,NEW.agent_name,NEW.device_id))
  EXECUTE FUNCTION pcp_changed_session_evidence();
CREATE OR REPLACE TRIGGER pcp_health_message_edit
  AFTER UPDATE OF session_id,ordinal,role,content,external_message_id ON messages
  FOR EACH ROW WHEN ((OLD.session_id,OLD.ordinal,OLD.role,OLD.content,OLD.external_message_id)
    IS DISTINCT FROM (NEW.session_id,NEW.ordinal,NEW.role,NEW.content,NEW.external_message_id))
  EXECUTE FUNCTION pcp_changed_session_evidence();
CREATE OR REPLACE TRIGGER pcp_health_message_delete
  AFTER DELETE ON messages FOR EACH ROW EXECUTE FUNCTION pcp_changed_session_evidence();
CREATE OR REPLACE TRIGGER pcp_health_attachment
  AFTER INSERT OR UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION pcp_changed_session_evidence();
-- Opening or changing an instruction is material. Merely delivering the
-- same answer (answered -> claimed -> consumed) does not change the result.
CREATE OR REPLACE TRIGGER pcp_health_question
  AFTER INSERT OR DELETE ON approval_questions FOR EACH ROW EXECUTE FUNCTION pcp_changed_session_evidence();
CREATE OR REPLACE TRIGGER pcp_health_answer
  AFTER UPDATE OF state,revision,decision ON approval_questions FOR EACH ROW WHEN (
    OLD.revision IS DISTINCT FROM NEW.revision OR OLD.decision IS DISTINCT FROM NEW.decision OR
    (OLD.state<>NEW.state AND NEW.state NOT IN ('claimed','consumed')))
  EXECUTE FUNCTION pcp_changed_session_evidence();

INSERT INTO schema_migrations(version,checksum) VALUES('049_session_health','session_health_v1')
  ON CONFLICT DO NOTHING;
