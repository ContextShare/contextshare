-- Do not pick a canonical session or rewrite historical device copies. The
-- registration lookup and trigger serialize *new* claims on the same tuple.
CREATE INDEX IF NOT EXISTS sessions_native_binding_idx ON sessions (
  owner_user_id, split_part(external_key,':',2),
  (CASE WHEN split_part(external_key,':',2)='opencode' THEN split_part(external_key,':',3)
        ELSE lower(split_part(external_key,':',3)) END)
) WHERE external_key ~ '^[^:]+:(codex|claude|opencode):[^:]+$';

CREATE OR REPLACE FUNCTION pcp_guard_session_binding() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE agent text; native text;
BEGIN
  IF TG_OP='UPDATE' AND OLD.external_key ~ '^[^:]+:(codex|claude|opencode):[^:]+$'
     AND OLD.external_key = OLD.device_id || ':' || OLD.agent_name || ':' || split_part(OLD.external_key,':',3) THEN
    IF (NEW.device_id, NEW.agent_name, NEW.external_key) IS DISTINCT FROM
       (OLD.device_id, OLD.agent_name, OLD.external_key) THEN
      RAISE EXCEPTION 'Unable to change identity: session binding / immutable device, agent and native thread' USING ERRCODE='55000';
    END IF;
    IF NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id THEN RETURN NEW; END IF;
  END IF;
  IF NEW.owner_user_id IS NULL OR NEW.external_key IS NULL OR
     NEW.external_key !~ '^[^:]+:(codex|claude|opencode):[^:]+$' THEN RETURN NEW; END IF;
  agent := split_part(NEW.external_key,':',2);
  native := split_part(NEW.external_key,':',3);
  IF agent <> 'opencode' THEN native := lower(native); END IF;
  PERFORM pg_advisory_xact_lock(42,hashtext(NEW.owner_user_id || ':' || agent || ':' || native));
  IF EXISTS (SELECT FROM sessions WHERE owner_user_id=NEW.owner_user_id AND id<>NEW.id
      AND split_part(external_key,':',2)=agent
      AND (CASE WHEN split_part(external_key,':',2)='opencode' THEN split_part(external_key,':',3)
                ELSE lower(split_part(external_key,':',3)) END)=native
      AND external_key ~ '^[^:]+:(codex|claude|opencode):[^:]+$') THEN
    RAISE EXCEPTION 'Unable to register session: session binding / NATIVE_THREAD_ALREADY_BOUND' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER pcp_session_binding_guard
  BEFORE INSERT OR UPDATE OF device_id,agent_name,external_key,owner_user_id ON sessions
  FOR EACH ROW EXECUTE FUNCTION pcp_guard_session_binding();

INSERT INTO schema_migrations(version,checksum) VALUES('042_session_bindings','session_bindings_v1') ON CONFLICT DO NOTHING;
