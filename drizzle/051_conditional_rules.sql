-- Project visibility does not convey ownership of the private library.
-- Shared rule bodies are deduplicated only within one account. The Git
-- source of the same bytes may differ across projects and revisions.
CREATE TABLE IF NOT EXISTS rule_bodies (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 65536),
  PRIMARY KEY (owner_id, digest)
);

CREATE TABLE IF NOT EXISTS rule_nodes (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository text NOT NULL CHECK (char_length(repository) BETWEEN 1 AND 300),
  task_id text REFERENCES tasks(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('shared','git','addition')),
  source_key text,
  UNIQUE (owner_id, id),
  UNIQUE (owner_id, project_id, repository, source_key),
  CHECK ((kind='addition' AND source_key IS NULL)
    OR (kind IN ('shared','git') AND source_key IS NOT NULL AND task_id IS NULL))
);
CREATE INDEX IF NOT EXISTS rule_nodes_scope ON rule_nodes(owner_id, project_id, task_id);

-- Append a revision for each explicit change, including publication and
-- withdrawal. Drafts never hide the most recent non-draft decision.
CREATE TABLE IF NOT EXISTS rule_revisions (
  owner_id text NOT NULL,
  node_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  state text NOT NULL CHECK (state IN ('mirror','draft','published','retired')),
  digest text NOT NULL,
  paths jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(paths)='array' AND jsonb_array_length(paths)<=16),
  source jsonb,
  rationale text NOT NULL CHECK (char_length(rationale) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (node_id, revision),
  FOREIGN KEY (owner_id,node_id) REFERENCES rule_nodes(owner_id,id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id,digest) REFERENCES rule_bodies(owner_id,digest) ON DELETE CASCADE,
  CHECK ((state='mirror' AND source IS NOT NULL AND jsonb_typeof(source)='object')
      OR (state<>'mirror' AND source IS NULL))
);
CREATE INDEX IF NOT EXISTS rule_revisions_active ON rule_revisions(node_id,revision DESC)
  WHERE state<>'draft';

-- Rules-only associations do not modify the shared task board, task_projects,
-- the writer's launch policy, or Git remotes.
CREATE TABLE IF NOT EXISTS rule_task_projects (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, task_id, project_id)
);

-- No Markdown, rendered prompts or raw filenames in the delivery ledger.
CREATE TABLE IF NOT EXISTS rule_deliveries (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest)='object'),
  first_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
  refreshes bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(owner_id,session_id,task_id,project_id,digest)
);

INSERT INTO schema_migrations(version,checksum) VALUES ('051_conditional_rules','conditional_rules_v1')
  ON CONFLICT DO NOTHING;
