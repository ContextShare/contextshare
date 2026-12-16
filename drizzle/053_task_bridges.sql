-- One owner decision covers one direction between two exact tasks.
-- Retain terminal IDs after a task disappears so a replay cannot create
-- another request. Neither terminal rows nor their paths authorize reads.
CREATE TABLE IF NOT EXISTS task_bridges (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  reader_task_id text NOT NULL,
  source_task_id text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  revision integer NOT NULL DEFAULT 1,
  boundary_hash text NOT NULL CHECK (boundary_hash ~ '^[a-f0-9]{64}$'),
  lineage text[] NOT NULL CHECK (cardinality(lineage) BETWEEN 2 AND 64),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id,id),
  CHECK (reader_task_id<>source_task_id),
  CHECK ((state='pending' AND revision=1) OR (state IN ('approved','denied') AND revision=2)
    OR (state IN ('revoked','invalidated') AND revision IN (2,3)))
);
CREATE UNIQUE INDEX IF NOT EXISTS task_bridges_open_pair
  ON task_bridges(owner_id,reader_task_id,source_task_id) WHERE state IN ('pending','approved');
CREATE INDEX IF NOT EXISTS task_bridges_active_lineage
  ON task_bridges USING gin(lineage) WHERE state IN ('pending','approved');

-- A complete, personally owned path must end at a real root within 32 levels.
-- A cycle, missing ancestor, foreign owner or unusable policy yields no row.
-- Only the nearest effective policy supplies the device allowlist.
CREATE OR REPLACE FUNCTION pcp_bridge_endpoint(account text, leaf text)
RETURNS TABLE(root_id text, path_ids text[], allowed jsonb, policy_revision integer, boundary_id text)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE path AS (
    SELECT id,parent_id,ARRAY[id] AS ids FROM tasks WHERE id=leaf AND owner_user_id=account
    UNION ALL
    SELECT t.id,t.parent_id,p.ids||t.id FROM path p JOIN tasks t ON t.id=p.parent_id
      WHERE t.owner_user_id=account AND cardinality(p.ids)<32 AND NOT t.id=ANY(p.ids)
  ), nearest AS (
    SELECT b.* FROM path p JOIN task_context_policies b ON b.task_id=p.id
    ORDER BY cardinality(p.ids) LIMIT 1
  )
  SELECT p.id,p.ids,b.instance_ids,b.revision,b.task_id
    FROM path p LEFT JOIN nearest b ON true
    WHERE p.parent_id IS NULL AND (b.task_id IS NULL OR (
      b.owner_user_id=account AND b.enabled AND b.revision>0
      AND CASE WHEN jsonb_typeof(b.instance_ids)='array' THEN
        jsonb_array_length(b.instance_ids) BETWEEN 1 AND 100 AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(b.instance_ids) item
          WHERE jsonb_typeof(item.value)<>'string' OR length(item.value #>> '{}') NOT BETWEEN 1 AND 100
        )
      ELSE false END))
$$;

-- A move followed by a move back, or removing a new restriction, must
-- never make an old approval effective again. Include changes at ancestors.
CREATE OR REPLACE FUNCTION pcp_invalidate_task_bridges() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected text;
BEGIN
  IF TG_TABLE_NAME='tasks' THEN
    affected:=OLD.id;
  ELSIF TG_OP='DELETE' THEN
    affected:=OLD.task_id;
  ELSE
    affected:=NEW.task_id;
    IF TG_OP='UPDATE' AND OLD.task_id<>NEW.task_id THEN
      UPDATE task_bridges SET state='invalidated',revision=revision+1,updated_at=clock_timestamp()
        WHERE state IN ('pending','approved') AND lineage @> ARRAY[OLD.task_id];
    END IF;
  END IF;
  UPDATE task_bridges SET state='invalidated',revision=revision+1,updated_at=clock_timestamp()
    WHERE state IN ('pending','approved') AND lineage @> ARRAY[affected];
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER pcp_bridge_task_move AFTER UPDATE OF parent_id,owner_user_id ON tasks FOR EACH ROW
  WHEN ((OLD.parent_id,OLD.owner_user_id) IS DISTINCT FROM (NEW.parent_id,NEW.owner_user_id))
  EXECUTE FUNCTION pcp_invalidate_task_bridges();
CREATE OR REPLACE TRIGGER pcp_bridge_task_delete AFTER DELETE ON tasks FOR EACH ROW
  EXECUTE FUNCTION pcp_invalidate_task_bridges();
CREATE OR REPLACE TRIGGER pcp_bridge_policy_change AFTER INSERT OR UPDATE OR DELETE ON task_context_policies
  FOR EACH ROW EXECUTE FUNCTION pcp_invalidate_task_bridges();

-- Audit each transition once, including automatic invalidation. Keep task
-- contents, policy lists and plugin credentials out of the event log.
CREATE OR REPLACE FUNCTION pcp_audit_task_bridge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO events(id,action,actor,details_json,created_at) VALUES(
    'evt_'||gen_random_uuid()::text,
    'context.bridge_'||CASE WHEN NEW.state='pending' THEN 'requested' ELSE NEW.state END,
    CASE WHEN NEW.state='invalidated' THEN 'system:context-boundary' ELSE 'human:'||NEW.owner_id END,
    jsonb_build_object('bridge_id',NEW.id,'reader_task_id',NEW.reader_task_id,
      'source_task_id',NEW.source_task_id,'revision',NEW.revision),clock_timestamp());
  IF TG_OP='UPDATE' AND OLD.state='approved' THEN
    DELETE FROM task_context_grants g USING sessions s WHERE s.id=g.session_id
      AND s.owner_user_id=NEW.owner_id AND s.task_id=NEW.reader_task_id;
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER pcp_bridge_audit AFTER INSERT OR UPDATE OF state ON task_bridges
  FOR EACH ROW EXECUTE FUNCTION pcp_audit_task_bridge();

INSERT INTO schema_migrations(version,checksum) VALUES ('053_task_bridges','task_bridges_v1')
  ON CONFLICT DO NOTHING;
