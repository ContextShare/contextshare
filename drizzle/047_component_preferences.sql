-- Absence of a key preserves the enabled default. Deployment policy wins.
ALTER TABLE users ADD COLUMN IF NOT EXISTS component_preferences
  jsonb NOT NULL DEFAULT '{}'::jsonb;

INSERT INTO schema_migrations(version,checksum)
  VALUES('047_component_preferences','component_preferences_v1') ON CONFLICT DO NOTHING;
