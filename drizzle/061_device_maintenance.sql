-- One owner/device identity survives renames, rotations and re-enrolment.
-- Full disk is a logical fallback. No filesystem paths, wildcard aliases,
-- device credentials or disk contents are stored in this project.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS maintenance_device_id text
  CHECK (maintenance_device_id IS NULL OR
    (length(btrim(maintenance_device_id))>0 AND canonical_key LIKE 'maintenance:%' AND git_remotes_json='[]'::jsonb AND NOT archived));
CREATE UNIQUE INDEX IF NOT EXISTS projects_maintenance_device
  ON projects(owner_user_id,maintenance_device_id) WHERE maintenance_device_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pcp_ensure_maintenance_project(account_id text, device text, device_name text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO projects(id,canonical_key,owner_user_id,maintenance_device_id,display_name,description)
  SELECT 'prj_'||gen_random_uuid(), 'maintenance:'||gen_random_uuid(),account_id,device,
    'Maintenance · '||left(coalesce(nullif(btrim(device_name),''),device),160),
    'System optimization, storage management and computer maintenance on this device. All local drives.'
  WHERE account_id IS NOT NULL AND length(btrim(device))>0
  ON CONFLICT (owner_user_id,maintenance_device_id) WHERE maintenance_device_id IS NOT NULL
  DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION pcp_device_maintenance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.purpose='upload' AND NEW.scope_session_id IS NULL AND NOT NEW.revoked
     AND NEW.client_type IN ('plugin','helper') THEN
    PERFORM pcp_ensure_maintenance_project(NEW.owner_user_id,NEW.device_id,NEW.label);
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_register_device_project
  AFTER INSERT OR UPDATE OF owner_user_id,device_id,purpose,scope_session_id,client_type,revoked
  ON plugin_instances FOR EACH ROW EXECUTE FUNCTION pcp_device_maintenance();

DO $$ DECLARE device record;
BEGIN
  FOR device IN SELECT DISTINCT ON (owner_user_id,device_id) owner_user_id,device_id,label
    FROM plugin_instances WHERE purpose='upload' AND scope_session_id IS NULL AND NOT revoked
      AND client_type IN ('plugin','helper') ORDER BY owner_user_id,device_id,created_at DESC,id
  LOOP
    PERFORM pcp_ensure_maintenance_project(device.owner_user_id,device.device_id,device.label);
  END LOOP;
END $$;

-- A project may be renamed, but never moved to a different account or
-- device, or converted to a Git project. Preserve ON DELETE SET NULL when
-- the account itself has gone away.
CREATE OR REPLACE FUNCTION pcp_maintenance_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.maintenance_device_id IS DISTINCT FROM NEW.maintenance_device_id OR
      (OLD.maintenance_device_id IS NOT NULL AND (
        NEW.canonical_key IS DISTINCT FROM OLD.canonical_key OR
        (NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id AND
          (NEW.owner_user_id IS NOT NULL OR EXISTS (SELECT FROM users WHERE id=OLD.owner_user_id)))
      )) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='The maintenance project identity is fixed to its registered device.';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_maintenance_identity
  BEFORE UPDATE OF maintenance_device_id,owner_user_id,canonical_key ON projects
  FOR EACH ROW EXECUTE FUNCTION pcp_maintenance_identity();

-- Both directions of a task link participate in the same lock. Otherwise a
-- simultaneous session move and task assignment could each see an empty task.
CREATE OR REPLACE FUNCTION pcp_enforce_local_project() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE device text; account_id text;
BEGIN
  IF TG_TABLE_NAME IN ('tasks','sessions') THEN
    IF TG_OP='UPDATE' AND NEW.owner_user_id IS NULL AND OLD.owner_user_id IS NOT NULL
        AND NOT EXISTS (SELECT FROM users WHERE id=OLD.owner_user_id) THEN RETURN NEW; END IF;
    IF TG_TABLE_NAME='tasks' THEN
      IF EXISTS (SELECT FROM task_projects t JOIN projects p ON p.id=t.project_id
          WHERE t.task_id=NEW.id AND p.maintenance_device_id IS NOT NULL AND
          p.owner_user_id IS DISTINCT FROM NEW.owner_user_id) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='A maintenance task must keep its registered owner.';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.task_id IS NOT NULL AND NOT NEW.archived THEN
      PERFORM FROM tasks WHERE id=NEW.task_id FOR SHARE;
      IF EXISTS (SELECT FROM task_projects t JOIN projects p ON p.id=t.project_id
          WHERE t.task_id=NEW.task_id AND p.maintenance_device_id IS NOT NULL AND
            (p.maintenance_device_id IS DISTINCT FROM NEW.device_id OR
             p.owner_user_id IS NULL OR p.owner_user_id IS DISTINCT FROM NEW.owner_user_id)) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='A maintenance task only accepts sessions from its registered device.';
      END IF;
    END IF;
  END IF;
  IF NEW.project_id IS NULL THEN RETURN NEW; END IF;
  SELECT maintenance_device_id,owner_user_id INTO device,account_id FROM projects WHERE id=NEW.project_id;
  IF device IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='sessions' THEN
    IF NEW.device_id=device AND NEW.owner_user_id=account_id THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='task_projects' THEN
    PERFORM FROM tasks WHERE id=NEW.task_id AND owner_user_id=account_id FOR NO KEY UPDATE;
    IF FOUND AND NOT EXISTS (SELECT FROM sessions WHERE task_id=NEW.task_id AND NOT archived AND
         (device_id IS DISTINCT FROM device OR owner_user_id IS DISTINCT FROM account_id))
       AND NOT EXISTS (SELECT FROM task_projects t JOIN projects p ON p.id=t.project_id
          WHERE t.task_id=NEW.task_id AND p.maintenance_device_id IS NOT NULL AND p.id<>NEW.project_id)
      THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='The maintenance project is limited to its registered device.';
END $$;
CREATE OR REPLACE TRIGGER pcp_session_device_project
  BEFORE INSERT OR UPDATE OF project_id,device_id,owner_user_id,task_id,archived
  ON sessions FOR EACH ROW EXECUTE FUNCTION pcp_enforce_local_project();
CREATE OR REPLACE TRIGGER pcp_task_device_owner BEFORE UPDATE OF owner_user_id
  ON tasks FOR EACH ROW EXECUTE FUNCTION pcp_enforce_local_project();
CREATE OR REPLACE TRIGGER pcp_task_device_project BEFORE INSERT OR UPDATE OF project_id,task_id
  ON task_projects FOR EACH ROW EXECUTE FUNCTION pcp_enforce_local_project();
CREATE OR REPLACE TRIGGER pcp_no_maintenance_checkout BEFORE INSERT OR UPDATE OF project_id
  ON project_workspaces FOR EACH ROW EXECUTE FUNCTION pcp_enforce_local_project();
CREATE OR REPLACE TRIGGER pcp_no_maintenance_alias BEFORE INSERT OR UPDATE OF project_id
  ON project_aliases FOR EACH ROW EXECUTE FUNCTION pcp_enforce_local_project();

INSERT INTO schema_migrations(version,checksum) VALUES ('061_device_maintenance','device_maintenance_v1')
  ON CONFLICT DO NOTHING;
