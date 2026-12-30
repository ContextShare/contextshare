-- Scope automatic roots to one owner. Never attach to an unrelated task
-- just because its display title happens to match a ChatGPT folder.
CREATE TABLE IF NOT EXISTS chatgpt_web_groups (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label_key text NOT NULL CHECK (length(label_key) BETWEEN 1 AND 768),
  parent_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id,label_key),
  UNIQUE (parent_id)
);

INSERT INTO schema_migrations(version,checksum) VALUES ('073_chatgpt_web_groups','chatgpt_web_groups_v1')
  ON CONFLICT DO NOTHING;
