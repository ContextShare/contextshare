-- The conversation UUID, never a supplied URL, is the private resume target.
-- Keep browser-only identifiers out of shared session metadata and audit events.
ALTER TABLE chatgpt_conversations
  ADD COLUMN IF NOT EXISTS source_project_id text
    CHECK (source_project_id ~ '^g-p-([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$'),
  ADD COLUMN IF NOT EXISTS source_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS active_leaf_id uuid;

UPDATE sessions s SET agent_name='chatgpt-web'
FROM chatgpt_conversations c
WHERE s.id=c.session_id AND s.owner_user_id=c.owner_id AND s.agent_name='chatgpt'
  AND s.class='trusted' AND s.principal IS NULL AND s.external_key IS NULL;

INSERT INTO schema_migrations(version,checksum) VALUES ('072_chatgpt_web_history','chatgpt_web_history_v1')
  ON CONFLICT DO NOTHING;
