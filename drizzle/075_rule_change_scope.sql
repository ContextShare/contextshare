-- The human-readable scope describes the intended change. Authorization
-- continues to use the project binding, task ancestry and file filters.
ALTER TABLE rule_revisions ADD COLUMN IF NOT EXISTS change_scope text;

CREATE OR REPLACE FUNCTION pcp_rule_default_scope(is_global boolean, is_task boolean, paths jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN is_global THEN 'All eligible tasks'
              WHEN is_task THEN 'This task and its subtasks' ELSE 'This project' END
      || CASE WHEN paths='[]'::jsonb THEN '' ELSE ' · Matching files' END
$$;

UPDATE rule_revisions r SET change_scope=pcp_rule_default_scope(
    n.project_id IS NULL,n.task_id IS NOT NULL,r.paths)
  FROM rule_nodes n WHERE r.node_id=n.id AND r.owner_id=n.owner_id AND r.change_scope IS NULL;

-- Old components and import commands may omit the new column. Preserve a
-- reviewed scope across revisions even during a rolling upgrade.
CREATE OR REPLACE FUNCTION pcp_rule_insert_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT coalesce((SELECT r.change_scope FROM rule_revisions r
    WHERE r.owner_id=NEW.owner_id AND r.node_id=NEW.node_id AND r.revision<NEW.revision
    ORDER BY r.revision DESC LIMIT 1),
    pcp_rule_default_scope(n.project_id IS NULL,n.task_id IS NOT NULL,NEW.paths))
  INTO NEW.change_scope FROM rule_nodes n WHERE n.id=NEW.node_id AND n.owner_id=NEW.owner_id;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_rule_scope_default
  BEFORE INSERT ON rule_revisions FOR EACH ROW WHEN (NEW.change_scope IS NULL)
  EXECUTE FUNCTION pcp_rule_insert_scope();

ALTER TABLE rule_revisions ALTER COLUMN change_scope SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='rule_revisions'::regclass
      AND conname='rule_revisions_change_scope') THEN
    ALTER TABLE rule_revisions ADD CONSTRAINT rule_revisions_change_scope CHECK (
      char_length(change_scope) BETWEEN 1 AND 300 AND change_scope ~ '[^[:space:]]'
      AND change_scope !~ '[[:cntrl:]]' AND position(chr(8232) in change_scope)=0
      AND position(chr(8233) in change_scope)=0);
  END IF;
END $$;

INSERT INTO schema_migrations(version,checksum) VALUES ('075_rule_change_scope','rule_change_scope_v1')
  ON CONFLICT DO NOTHING;
