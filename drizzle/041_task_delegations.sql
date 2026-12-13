-- No backfill: a historical spawn or task placement is not proof of creation.
CREATE TABLE IF NOT EXISTS task_delegations (
  child_id text PRIMARY KEY REFERENCES session_spawns(child_id) ON DELETE CASCADE,
  task_id text NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  initial_parent_id text,
  creator_id text REFERENCES sessions(id) ON DELETE CASCADE,
  parent_task_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completion_id uuid,
  completed_at timestamptz,
  archived_at timestamptz,
  CHECK ((creator_id IS NULL) = (parent_task_id IS NULL)),
  CHECK (creator_id <> child_id AND parent_task_id <> task_id),
  CHECK ((completion_id IS NULL) = (completed_at IS NULL)),
  CHECK (completion_id IS NULL OR creator_id IS NOT NULL),
  UNIQUE (creator_id, completion_id)
);
CREATE INDEX IF NOT EXISTS task_delegations_parent_idx ON task_delegations(parent_task_id);
INSERT INTO schema_migrations(version,checksum) VALUES('041_task_delegations','task_delegations_v1')
ON CONFLICT DO NOTHING;
