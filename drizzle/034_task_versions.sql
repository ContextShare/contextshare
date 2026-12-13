-- 034_task_versions: append-only task change history with reversible snapshots.
-- The task id is deliberately not a foreign key so history survives task deletion.

CREATE TABLE IF NOT EXISTS task_versions (
  id text PRIMARY KEY,
  task_id text NOT NULL,
  action text NOT NULL,
  actor text NOT NULL,
  changed_fields_json jsonb NOT NULL DEFAULT '{}',
  before_snapshot_json jsonb,
  after_snapshot_json jsonb,
  reverted_version_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS task_versions_task_id_created_at_idx
  ON task_versions (task_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS task_versions_reverted_version_id_idx
  ON task_versions (reverted_version_id);

CREATE OR REPLACE FUNCTION pcp_task_version_actor() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('pcp.actor', true), ''), 'system')
$$;

CREATE OR REPLACE FUNCTION pcp_task_version_snapshot(task_row tasks) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT to_jsonb(task_row)
$$;

CREATE OR REPLACE FUNCTION pcp_record_task_version(
  version_task_id text,
  version_action text,
  version_actor text,
  version_changed_fields jsonb,
  version_before jsonb,
  version_after jsonb,
  version_reverted_id text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO task_versions (
    id, task_id, action, actor, changed_fields_json,
    before_snapshot_json, after_snapshot_json, reverted_version_id, created_at
  ) VALUES (
    'tver_' || md5(random()::text || clock_timestamp()::text),
    version_task_id,
    version_action,
    COALESCE(NULLIF(version_actor, ''), pcp_task_version_actor()),
    COALESCE(version_changed_fields, '{}'::jsonb),
    version_before,
    version_after,
    version_reverted_id,
    now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION pcp_capture_task_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  before_snapshot jsonb;
  after_snapshot jsonb;
  changed_fields jsonb;
  reverted_id text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    after_snapshot := pcp_task_version_snapshot(NEW);
    PERFORM pcp_record_task_version(NEW.id, 'task.created', pcp_task_version_actor(), '{}', NULL, after_snapshot);
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    before_snapshot := pcp_task_version_snapshot(OLD);
    PERFORM pcp_record_task_version(OLD.id, 'task.deleted', pcp_task_version_actor(), '{}', before_snapshot, NULL);
    RETURN OLD;
  END IF;

  before_snapshot := pcp_task_version_snapshot(OLD);
  after_snapshot := pcp_task_version_snapshot(NEW);
  SELECT COALESCE(jsonb_object_agg(keys.key, jsonb_build_object(
    'before', before_snapshot -> keys.key,
    'after', after_snapshot -> keys.key
  )), '{}'::jsonb)
  INTO changed_fields
  FROM jsonb_object_keys(after_snapshot) AS keys(key)
  WHERE keys.key <> 'updated_at'
    AND (before_snapshot -> keys.key) IS DISTINCT FROM (after_snapshot -> keys.key);

  IF changed_fields = '{}'::jsonb THEN
    RETURN NEW;
  END IF;

  reverted_id := NULLIF(current_setting('pcp.reverted_version_id', true), '');
  PERFORM pcp_record_task_version(
    NEW.id,
    CASE WHEN reverted_id IS NULL THEN 'task.updated' ELSE 'task.reverted' END,
    pcp_task_version_actor(),
    changed_fields,
    before_snapshot,
    after_snapshot,
    reverted_id
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pcp_task_version_capture ON tasks;
CREATE TRIGGER pcp_task_version_capture
AFTER INSERT OR UPDATE OR DELETE ON tasks
FOR EACH ROW EXECUTE FUNCTION pcp_capture_task_version();

CREATE OR REPLACE FUNCTION pcp_capture_task_session_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  task_id text;
  task_snapshot jsonb;
  change jsonb;
BEGIN
  IF OLD.task_id IS NOT DISTINCT FROM NEW.task_id THEN
    RETURN NEW;
  END IF;

  FOREACH task_id IN ARRAY ARRAY[
    OLD.task_id,
    NEW.task_id
  ] LOOP
    IF task_id IS NULL THEN
      CONTINUE;
    END IF;
    SELECT pcp_task_version_snapshot(t) INTO task_snapshot FROM tasks t WHERE t.id = task_id;
    IF task_snapshot IS NULL THEN
      CONTINUE;
    END IF;
    change := jsonb_build_object(
      'session_id', jsonb_build_object('before', OLD.id, 'after', NEW.id),
      'session_task_id', jsonb_build_object('before', OLD.task_id, 'after', NEW.task_id)
    );
    PERFORM pcp_record_task_version(
      task_id,
      CASE WHEN NEW.task_id IS NULL THEN 'task.session_unlinked' ELSE 'task.session_linked' END,
      pcp_task_version_actor(),
      change,
      task_snapshot,
      task_snapshot,
      NULLIF(current_setting('pcp.reverted_version_id', true), '')
    );
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pcp_task_session_version_capture ON sessions;
CREATE TRIGGER pcp_task_session_version_capture
AFTER UPDATE OF task_id ON sessions
FOR EACH ROW EXECUTE FUNCTION pcp_capture_task_session_version();



CREATE OR REPLACE FUNCTION pcp_capture_task_project_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  task_id text;
  task_snapshot jsonb;
  before_value jsonb;
  after_value jsonb;
BEGIN
  task_id := COALESCE(NEW.task_id, OLD.task_id);
  SELECT pcp_task_version_snapshot(t) INTO task_snapshot FROM tasks t WHERE t.id = task_id;
  IF task_snapshot IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    before_value := jsonb_build_object('project_id', OLD.project_id, 'is_primary', OLD.is_primary);
    after_value := NULL;
  ELSE
    before_value := CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('project_id', OLD.project_id, 'is_primary', OLD.is_primary) ELSE NULL END;
    after_value := jsonb_build_object('project_id', NEW.project_id, 'is_primary', NEW.is_primary);
  END IF;
  PERFORM pcp_record_task_version(
    task_id,
    CASE TG_OP WHEN 'INSERT' THEN 'task.project_linked' WHEN 'DELETE' THEN 'task.project_unlinked' ELSE 'task.project_updated' END,
    pcp_task_version_actor(),
    jsonb_build_object('project', jsonb_build_object('before', before_value, 'after', after_value)),
    task_snapshot,
    task_snapshot,
    NULLIF(current_setting('pcp.reverted_version_id', true), '')
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS pcp_task_project_version_capture ON task_projects;
CREATE TRIGGER pcp_task_project_version_capture
AFTER INSERT OR UPDATE OR DELETE ON task_projects
FOR EACH ROW EXECUTE FUNCTION pcp_capture_task_project_version();

CREATE OR REPLACE FUNCTION pcp_capture_task_resource_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  task_id text;
  task_snapshot jsonb;
  before_value jsonb;
  after_value jsonb;
BEGIN
  task_id := COALESCE(NEW.task_id, OLD.task_id);
  SELECT pcp_task_version_snapshot(t) INTO task_snapshot FROM tasks t WHERE t.id = task_id;
  IF task_snapshot IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    before_value := jsonb_build_object('resource_id', OLD.id, 'title', OLD.title, 'url', OLD.url, 'kind', OLD.kind, 'source', OLD.source, 'created_at', OLD.created_at);
    after_value := NULL;
  ELSE
    before_value := CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('resource_id', OLD.id, 'title', OLD.title, 'url', OLD.url, 'kind', OLD.kind, 'source', OLD.source, 'created_at', OLD.created_at) ELSE NULL END;
    after_value := jsonb_build_object('resource_id', NEW.id, 'title', NEW.title, 'url', NEW.url, 'kind', NEW.kind, 'source', NEW.source, 'created_at', NEW.created_at);
  END IF;
  PERFORM pcp_record_task_version(
    task_id,
    CASE TG_OP WHEN 'INSERT' THEN 'task.resource_added' WHEN 'DELETE' THEN 'task.resource_removed' ELSE 'task.resource_updated' END,
    pcp_task_version_actor(),
    jsonb_build_object('resource', jsonb_build_object('before', before_value, 'after', after_value)),
    task_snapshot,
    task_snapshot,
    NULLIF(current_setting('pcp.reverted_version_id', true), '')
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS pcp_task_resource_version_capture ON task_resources;
CREATE TRIGGER pcp_task_resource_version_capture
AFTER INSERT OR UPDATE OR DELETE ON task_resources
FOR EACH ROW EXECUTE FUNCTION pcp_capture_task_resource_version();

INSERT INTO task_versions (
  id, task_id, action, actor, changed_fields_json,
  before_snapshot_json, after_snapshot_json, created_at
)
SELECT
  'tver_' || md5('task-backfill:' || t.id),
  t.id,
  'task.created',
  'migration:034',
  '{}'::jsonb,
  NULL,
  to_jsonb(t),
  t.created_at
FROM tasks t
WHERE NOT EXISTS (
  SELECT 1 FROM task_versions v
  WHERE v.task_id = t.id AND v.action = 'task.created'
);

INSERT INTO schema_migrations (version, checksum)
VALUES ('034_task_versions', 'append_only_task_snapshots_revertable_history')
ON CONFLICT (version) DO NOTHING;
