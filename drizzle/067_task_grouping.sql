-- Routing is an explicit per-account choice, separate from the editable
-- Markdown. Pin the exact global publication and recheck the root on use.
CREATE TABLE IF NOT EXISTS rule_task_grouping (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version uuid NOT NULL,
  node_id uuid NOT NULL,
  revision integer NOT NULL,
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 256),
  label_key text NOT NULL CHECK (char_length(label_key)>0),
  parent_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  is_default boolean NOT NULL DEFAULT false,
  PRIMARY KEY (owner_id,label_key),
  FOREIGN KEY (owner_id,node_id) REFERENCES rule_nodes(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY (node_id,revision) REFERENCES rule_revisions(node_id,revision) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS rule_task_grouping_default ON rule_task_grouping(owner_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS rule_task_grouping_parent ON rule_task_grouping(parent_id);

INSERT INTO schema_migrations(version,checksum) VALUES ('067_task_grouping','task_grouping_v1')
  ON CONFLICT DO NOTHING;
