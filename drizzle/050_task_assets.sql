-- Only text explicitly saved through the private task editor. Existing
-- message attachments stay in their original tables and blob storage.
-- Ownership is a separate key so moving a task cannot transfer its notes.
CREATE TABLE IF NOT EXISTS task_assets (
  id uuid PRIMARY KEY,
  owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 96 AND octet_length(name) <= 240),
  version integer NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 1024),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 65536),
  written_bytes bigint NOT NULL CHECK (written_bytes BETWEEN size_bytes AND 8388608),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS task_assets_owner_task_name
  ON task_assets (owner_user_id, task_id, lower(name));
CREATE INDEX IF NOT EXISTS task_assets_task_id ON task_assets (task_id);

INSERT INTO schema_migrations(version,checksum)
  VALUES('050_task_assets','task_assets_v1') ON CONFLICT DO NOTHING;
