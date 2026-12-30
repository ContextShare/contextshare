-- Keep task-derived folder pins separate from the prompt and its revision
-- history. The ID outlives a deleted project so a later task link can
-- never silently relocate an existing folder.
CREATE TABLE IF NOT EXISTS approval_preview_projects (
  approval_id uuid PRIMARY KEY REFERENCES approval_questions(id) ON DELETE CASCADE,
  project_id text NOT NULL,
  legacy_unowned boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version,checksum) VALUES('071_approval_preview_projects','approval_preview_projects_v1')
  ON CONFLICT DO NOTHING;
