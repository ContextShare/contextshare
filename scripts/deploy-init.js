const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const crypto = require('crypto');
const { promisify } = require('util');
const postgres = require('postgres');
const { readProjectVersion } = require('./project-version');

const scryptAsync = promisify(crypto.scrypt);
const PROJECT = 'personal-context-protocol';
const VERSION = readProjectVersion();
const MIN_ADMIN_TOKEN_LENGTH = 32;

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function generateSalt() {
  return crypto.randomBytes(16).toString('hex');
}

async function hashToken(token, salt) {
  const hash = await scryptAsync(token, salt, 32);
  return `scrypt:${hash.toString('hex')}`;
}

function validateAdminToken(token) {
  return token.trim().length >= MIN_ADMIN_TOKEN_LENGTH;
}

function logHeader(title) {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  ${PROJECT} v${VERSION} - ${title}`);
  console.log(`${'='.repeat(70)}\n`);
}

function logGeneratedAdminToken(token, reason) {
  logHeader('generated deployment admin token');
  console.log(`Reason: ${reason}`);
  console.log(`Admin token: ${token}`);
  console.log('Log in with this token, then change it immediately in Settings before using the dashboard.');
  console.log('After rotation, the real admin credential will not be printed in logs.');
  console.log(`\n${'='.repeat(70)}\n`);
}

function schemaStatements(version) {
  const escapedVersion = version.replace(/'/g, "''");
  return [
    `CREATE TABLE IF NOT EXISTS app_instance (
      id text PRIMARY KEY DEFAULT 'instance_1',
      created_at timestamptz NOT NULL DEFAULT now(),
      initialized_at timestamptz,
      version text NOT NULL DEFAULT '${escapedVersion}'
    )`,
    `CREATE TABLE IF NOT EXISTS ui_auth (
      id text PRIMARY KEY DEFAULT 'ui_1',
      token_hash text NOT NULL,
      salt text NOT NULL,
      source text NOT NULL DEFAULT 'deploy',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz
    )`,
    `CREATE TABLE IF NOT EXISTS topics (
      id text PRIMARY KEY,
      title text NOT NULL,
      description text,
      archived boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id text PRIMARY KEY,
      topic_id text REFERENCES topics(id),
      title text NOT NULL,
      mode text NOT NULL DEFAULT 'wild',
      public boolean NOT NULL DEFAULT false,
      archived boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      last_message_at timestamptz
    )`,
    `CREATE TABLE IF NOT EXISTS session_tokens (
      id text PRIMARY KEY,
      session_id text NOT NULL REFERENCES sessions(id),
      token_hash text NOT NULL,
      salt text NOT NULL,
      name text NOT NULL,
      can_rename_session boolean NOT NULL DEFAULT false,
      revoked boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz,
      last_used_at timestamptz,
      token_prefix text
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id text PRIMARY KEY,
      session_id text NOT NULL REFERENCES sessions(id),
      topic_id text REFERENCES topics(id),
      ordinal integer NOT NULL,
      role text NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool', 'correction')),
      content text NOT NULL,
      content_type text NOT NULL DEFAULT 'markdown' CHECK (content_type IN ('text', 'markdown', 'json')),
      provider text,
      base_model text,
      provider_timestamp timestamptz,
      observed_at timestamptz NOT NULL,
      source_json jsonb,
      metadata_json jsonb DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (session_id, ordinal)
    )`,
    `CREATE TABLE IF NOT EXISTS compactions (
      id text PRIMARY KEY,
      session_id text NOT NULL REFERENCES sessions(id),
      summary text NOT NULL,
      timeline_json jsonb,
      decisions_json jsonb,
      requirements_json jsonb,
      open_questions_json jsonb,
      artifacts_json jsonb,
      warnings_json jsonb,
      provider text,
      base_model text,
      created_at timestamptz NOT NULL DEFAULT now(),
      metadata_json jsonb DEFAULT '{}'
    )`,
    `CREATE TABLE IF NOT EXISTS events (
      id text PRIMARY KEY,
      session_id text REFERENCES sessions(id),
      topic_id text REFERENCES topics(id),
      action text NOT NULL,
      actor text NOT NULL,
      details_json jsonb DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now(),
      checksum text
    )`,
    // Defensive upgrade for deployments initialized before token expiration existed.
    'ALTER TABLE session_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz',
    // Admin credential provenance. Added nullable so a pre-existing credential is
    // marked 'user' (never auto-rotated) rather than treated as deploy-generated.
    'ALTER TABLE ui_auth ADD COLUMN IF NOT EXISTS source text',
    "UPDATE ui_auth SET source = 'user' WHERE source IS NULL",
    // Allow uncategorized sessions (and their messages) to have no topic.
    'ALTER TABLE sessions ALTER COLUMN topic_id DROP NOT NULL',
    'ALTER TABLE messages ALTER COLUMN topic_id DROP NOT NULL',
    // Public read-only sharing of a session.
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS public boolean NOT NULL DEFAULT false',
    // Recording mode the agent is told to honor (wild = may redact, exact = verbatim).
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'wild'",
    'CREATE INDEX IF NOT EXISTS messages_session_id_idx ON messages(session_id)',
    'CREATE INDEX IF NOT EXISTS messages_topic_id_idx ON messages(topic_id)',
    'CREATE INDEX IF NOT EXISTS sessions_topic_id_idx ON sessions(topic_id)',
    'CREATE INDEX IF NOT EXISTS session_tokens_hash_idx ON session_tokens(token_prefix)',
    'CREATE INDEX IF NOT EXISTS session_tokens_session_id_idx ON session_tokens(session_id)',
    'CREATE INDEX IF NOT EXISTS events_session_id_idx ON events(session_id)',
    'CREATE INDEX IF NOT EXISTS events_created_at_idx ON events(created_at)',
    'CREATE INDEX IF NOT EXISTS compactions_session_id_idx ON compactions(session_id)',
    `CREATE TABLE IF NOT EXISTS scoped_tokens (
      id text PRIMARY KEY,
      token_hash text NOT NULL,
      salt text NOT NULL,
      token_prefix text,
      name text NOT NULL,
      scope text NOT NULL CHECK (scope IN ('global', 'folder', 'session')),
      folder_id text REFERENCES topics(id),
      session_id text REFERENCES sessions(id),
      permissions_json jsonb DEFAULT '{}',
      revoked boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz,
      last_used_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS scoped_tokens_prefix_idx ON scoped_tokens(token_prefix)',
    'CREATE INDEX IF NOT EXISTS scoped_tokens_folder_idx ON scoped_tokens(folder_id)',
    'CREATE INDEX IF NOT EXISTS scoped_tokens_session_idx ON scoped_tokens(session_id)',
    `CREATE TABLE IF NOT EXISTS session_links (
      id text PRIMARY KEY,
      session_a text NOT NULL REFERENCES sessions(id),
      session_b text NOT NULL REFERENCES sessions(id),
      label text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (session_a, session_b)
    )`,
    'CREATE INDEX IF NOT EXISTS session_links_a_idx ON session_links(session_a)',
    'CREATE INDEX IF NOT EXISTS session_links_b_idx ON session_links(session_b)',
    // Migration 011 (identity). Must match IDENTITY_SCHEMA_STATEMENTS in
    // src/lib/setup-schema.ts (checked by tests/identity-schema.test.ts).
    `CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY,
      oidc_issuer text NOT NULL,
      oidc_sub text NOT NULL,
      display_name text NOT NULL,
      email text,
      groups_json jsonb NOT NULL DEFAULT '[]',
      is_admin boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_login_at timestamptz,
      UNIQUE (oidc_issuer, oidc_sub)
    )`,
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS picture_url text',
    `CREATE TABLE IF NOT EXISTS identities (
      principal text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      link_method text NOT NULL CHECK (link_method IN ('claim', 'admin')),
      linked_at timestamptz NOT NULL DEFAULT now()
    )`,
    'CREATE INDEX IF NOT EXISTS identities_user_id_idx ON identities(user_id)',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS owner_user_id text REFERENCES users(id) ON DELETE SET NULL',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS principal text',
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS class text NOT NULL DEFAULT 'unattributed' CHECK (class IN ('trusted', 'unattributed', 'group'))",
    'CREATE INDEX IF NOT EXISTS sessions_owner_user_id_idx ON sessions(owner_user_id)',
    'CREATE INDEX IF NOT EXISTS sessions_principal_idx ON sessions(principal)',
    `CREATE TABLE IF NOT EXISTS claims (
      id text PRIMARY KEY,
      code_hash text NOT NULL UNIQUE,
      session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      principal text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      redeemed_by text REFERENCES users(id) ON DELETE SET NULL,
      redeemed_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS claims_session_id_idx ON claims(session_id)',
    `CREATE TABLE IF NOT EXISTS claim_attempts (
      id text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      succeeded boolean NOT NULL,
      attempted_at timestamptz NOT NULL DEFAULT now()
    )`,
    'CREATE INDEX IF NOT EXISTS claim_attempts_user_time_idx ON claim_attempts(user_id, attempted_at)',
    `CREATE TABLE IF NOT EXISTS web_sessions (
      id_hash text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      last_seen_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS web_sessions_user_id_idx ON web_sessions(user_id)',
    'CREATE INDEX IF NOT EXISTS web_sessions_expires_at_idx ON web_sessions(expires_at)',
    `CREATE TABLE IF NOT EXISTS oidc_login_states (
      id_hash text PRIMARY KEY,
      state text NOT NULL,
      nonce text NOT NULL,
      code_verifier text NOT NULL,
      return_to text NOT NULL DEFAULT '/dashboard',
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS oidc_login_states_expires_at_idx ON oidc_login_states(expires_at)',
    // Migration 012 (service sync). Must match SERVICE_SCHEMA_STATEMENTS.
    `CREATE TABLE IF NOT EXISTS service_credentials (
      id text PRIMARY KEY,
      name text NOT NULL,
      token_hash text NOT NULL,
      salt text NOT NULL,
      token_prefix text NOT NULL,
      principal_prefixes_json jsonb NOT NULL DEFAULT '[]',
      revoked boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz,
      last_used_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS service_credentials_prefix_idx ON service_credentials(token_prefix)',
    `CREATE TABLE IF NOT EXISTS turn_grants (
      id text PRIMARY KEY,
      credential_id text NOT NULL REFERENCES service_credentials(id) ON DELETE CASCADE,
      session_key text NOT NULL,
      principal text NOT NULL,
      home_session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      readable_session_ids_json jsonb NOT NULL DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS turn_grants_lookup_idx ON turn_grants(credential_id, session_key, expires_at)',
    'CREATE INDEX IF NOT EXISTS turn_grants_home_session_idx ON turn_grants(home_session_id)',
    `CREATE TABLE IF NOT EXISTS synced_turns (
      session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      external_key text NOT NULL,
      first_ordinal integer NOT NULL,
      message_count integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, external_key)
    )`,
    // Migration 013 (projects). Must match PROJECT_SCHEMA_STATEMENTS.
    `CREATE TABLE IF NOT EXISTS projects (
      id text PRIMARY KEY,
      canonical_key text NOT NULL UNIQUE,
      display_name text NOT NULL,
      description text,
      git_remotes_json jsonb NOT NULL DEFAULT '[]',
      owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
      sync_clock_json jsonb NOT NULL DEFAULT '{}',
      archived boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    'CREATE INDEX IF NOT EXISTS projects_owner_user_id_idx ON projects(owner_user_id)',
    `CREATE TABLE IF NOT EXISTS project_aliases (
      alias_key text PRIMARY KEY,
      project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source text NOT NULL DEFAULT 'manual',
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    'CREATE INDEX IF NOT EXISTS project_aliases_project_id_idx ON project_aliases(project_id)',
    `CREATE TABLE IF NOT EXISTS project_workspaces (
      id text PRIMARY KEY,
      project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      device_id text NOT NULL,
      device_label text,
      device_kind text NOT NULL CHECK (device_kind IN ('openclaw-container', 'linux', 'linux-remote', 'windows', 'macos')),
      directory text NOT NULL,
      default_branch text,
      last_seen_at timestamptz,
      sync_clock_json jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (project_id, device_id, directory)
    )`,
    'CREATE INDEX IF NOT EXISTS project_workspaces_device_directory_idx ON project_workspaces(device_id, directory)',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS project_id text REFERENCES projects(id) ON DELETE SET NULL',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS context_title text',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS context_summary text',
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sync_clock_json jsonb NOT NULL DEFAULT '{}'",
    'CREATE INDEX IF NOT EXISTS sessions_project_id_idx ON sessions(project_id)',
    'ALTER TABLE messages ADD COLUMN IF NOT EXISTS external_message_id text',
    'CREATE UNIQUE INDEX IF NOT EXISTS messages_session_external_message_idx ON messages(session_id, external_message_id) WHERE external_message_id IS NOT NULL',
    `CREATE TABLE IF NOT EXISTS sync_conflicts (
      id text PRIMARY KEY,
      entity_type text NOT NULL CHECK (entity_type IN ('session', 'project')),
      entity_id text NOT NULL,
      field text NOT NULL,
      reason text NOT NULL,
      kept_value_json jsonb,
      kept_at timestamptz,
      kept_device text,
      lost_value_json jsonb,
      lost_at timestamptz,
      lost_device text,
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
      created_at timestamptz NOT NULL DEFAULT now(),
      resolved_at timestamptz,
      resolved_by text
    )`,
    'CREATE INDEX IF NOT EXISTS sync_conflicts_entity_idx ON sync_conflicts(entity_type, entity_id)',
    'CREATE INDEX IF NOT EXISTS sync_conflicts_status_idx ON sync_conflicts(status)',
    `CREATE TABLE IF NOT EXISTS merge_tasks (
      id text PRIMARY KEY,
      conflict_id text REFERENCES sync_conflicts(id) ON DELETE SET NULL,
      entity_type text NOT NULL CHECK (entity_type IN ('session', 'project')),
      entity_id text NOT NULL,
      field text NOT NULL,
      versions_json jsonb NOT NULL,
      instructions text,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
      requested_by text NOT NULL,
      result_value_json jsonb,
      completed_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz
    )`,
    'CREATE INDEX IF NOT EXISTS merge_tasks_status_idx ON merge_tasks(status, created_at)',
    // Migration 014 (broker). Must match BROKER_SCHEMA_STATEMENTS.
    "ALTER TABLE service_credentials ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'channel' CHECK (kind IN ('channel', 'ingress', 'broker'))",
    'ALTER TABLE service_credentials ADD COLUMN IF NOT EXISTS delegate_credential_id text REFERENCES service_credentials(id) ON DELETE SET NULL',
    "ALTER TABLE turn_grants ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'service' CHECK (origin IN ('service', 'broker'))",
    'ALTER TABLE turn_grants ADD COLUMN IF NOT EXISTS agent text',
    'ALTER TABLE turn_grants ADD COLUMN IF NOT EXISTS delegate_credential_id text REFERENCES service_credentials(id) ON DELETE SET NULL',
    'ALTER TABLE turn_grants ADD COLUMN IF NOT EXISTS external_key text',
    'ALTER TABLE turn_grants ADD COLUMN IF NOT EXISTS broker_credential_id text REFERENCES service_credentials(id) ON DELETE SET NULL',
    `CREATE TABLE IF NOT EXISTS broker_replay (
        credential_id text NOT NULL REFERENCES service_credentials(id) ON DELETE CASCADE,
        nonce text NOT NULL,
        seen_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (credential_id, nonce)
      )`,
    'CREATE INDEX IF NOT EXISTS broker_replay_seen_at_idx ON broker_replay(seen_at)',
    `CREATE TABLE IF NOT EXISTS message_sync_keys (
    session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    external_id text NOT NULL,
    message_id text NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    PRIMARY KEY (session_id, external_id)
)`,
    `CREATE TABLE IF NOT EXISTS attachments (
  id text PRIMARY KEY,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  external_key text NOT NULL,
  blob_sha256 text NOT NULL,
  upload_sha256 text NOT NULL,
  size_bytes integer NOT NULL,
  mime_type text NOT NULL,
  filename text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(session_id, external_key)
)`,
    `CREATE INDEX IF NOT EXISTS attachments_message_idx ON attachments(message_id)`,
    `CREATE INDEX IF NOT EXISTS attachments_blob_idx ON attachments(blob_sha256)`,
    // Migration 017 (tasks). Must match TASK_SCHEMA_STATEMENTS in
    // src/lib/setup-schema.ts and drizzle/0017_tasks.sql.
    `CREATE TABLE IF NOT EXISTS task_boards (
    id text PRIMARY KEY,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
    `CREATE TABLE IF NOT EXISTS tasks (
    id text PRIMARY KEY,
    parent_id text REFERENCES tasks(id) ON DELETE CASCADE,
    topic_id text REFERENCES topics(id) ON DELETE SET NULL,
    title text NOT NULL,
    description text,
    completed boolean NOT NULL DEFAULT false,
    completed_at timestamptz,
    priority integer NOT NULL DEFAULT 0,
    expected_turns integer,
    due_at timestamptz,
    position double precision NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
    'CREATE INDEX IF NOT EXISTS tasks_topic_id_idx ON tasks(topic_id)',
    'CREATE INDEX IF NOT EXISTS tasks_parent_id_idx ON tasks(parent_id)',
    `CREATE TABLE IF NOT EXISTS task_projects (
    task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    is_primary boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, project_id)
  )`,
    'CREATE INDEX IF NOT EXISTS task_projects_project_id_idx ON task_projects(project_id)',
    `CREATE TABLE IF NOT EXISTS task_resources (
    id text PRIMARY KEY,
    task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title text NOT NULL,
    url text NOT NULL,
    kind text NOT NULL DEFAULT 'doc' CHECK (kind IN ('doc', 'remote', 'local')),
    source text NOT NULL DEFAULT 'human' CHECK (source IN ('agent', 'human')),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
    'CREATE INDEX IF NOT EXISTS task_resources_task_id_idx ON task_resources(task_id)',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS task_id text REFERENCES tasks(id) ON DELETE SET NULL',
    'CREATE INDEX IF NOT EXISTS sessions_task_id_idx ON sessions(task_id)',
    // Migration 018 (task attributes). Must match TASK_ATTR_SCHEMA_STATEMENTS
    // in src/lib/setup-schema.ts and drizzle/0018_task_attributes.sql.
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS agent_name text',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_id text',
    'CREATE INDEX IF NOT EXISTS sessions_device_id_idx ON sessions(device_id)',
    'ALTER TABLE tasks ADD COLUMN IF NOT EXISTS external_key text',
    'CREATE UNIQUE INDEX IF NOT EXISTS tasks_external_key_idx ON tasks(external_key)',
    // Migration 019 (access codes). Must match ACCESS_CODE_SCHEMA_STATEMENTS
    // in src/lib/setup-schema.ts and drizzle/019_access_codes.sql.
    `CREATE TABLE IF NOT EXISTS access_codes (
    id text PRIMARY KEY,
    code_hash text NOT NULL,
    salt text NOT NULL,
    code_prefix text NOT NULL,
    session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked boolean NOT NULL DEFAULT false
  )`,
    'CREATE UNIQUE INDEX IF NOT EXISTS access_codes_code_hash_idx ON access_codes(code_hash)',
    'CREATE INDEX IF NOT EXISTS access_codes_prefix_idx ON access_codes(code_prefix)',
    'CREATE INDEX IF NOT EXISTS access_codes_session_id_idx ON access_codes(session_id)',
    // Migration 020: enforce session -> task -> category topic consistency.
    `CREATE OR REPLACE FUNCTION sync_session_topic_from_task() RETURNS trigger AS $$
  BEGIN
    UPDATE sessions SET topic_id = NEW.topic_id, updated_at = now()
    WHERE task_id = NEW.id AND topic_id IS DISTINCT FROM NEW.topic_id;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql`,
    'DROP TRIGGER IF EXISTS task_topic_sync_sessions ON tasks',
    'CREATE TRIGGER task_topic_sync_sessions AFTER UPDATE OF topic_id ON tasks FOR EACH ROW EXECUTE FUNCTION sync_session_topic_from_task()',
    `CREATE OR REPLACE FUNCTION sync_task_topic_from_session() RETURNS trigger AS $$
  BEGIN
    IF NEW.task_id IS NOT NULL THEN
      UPDATE tasks SET topic_id = NEW.topic_id, updated_at = now()
      WHERE id = NEW.task_id AND topic_id IS DISTINCT FROM NEW.topic_id;
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql`,
    'DROP TRIGGER IF EXISTS session_topic_sync_task ON sessions',
    'CREATE TRIGGER session_topic_sync_task AFTER UPDATE OF topic_id ON sessions FOR EACH ROW EXECUTE FUNCTION sync_task_topic_from_session()',
    // Migration 021: priority is optional (empty = unset). The one-time
    // UPDATE tasks SET priority = 3 is NOT here — it must run only once.
    'ALTER TABLE tasks ALTER COLUMN priority DROP NOT NULL',
    'ALTER TABLE tasks ALTER COLUMN priority SET DEFAULT NULL',
    'ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner_user_id text REFERENCES users(id) ON DELETE SET NULL',
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS external_key text',
    'CREATE UNIQUE INDEX IF NOT EXISTS sessions_external_key_idx ON sessions(external_key) WHERE external_key IS NOT NULL',
    'ALTER TABLE topics ADD COLUMN IF NOT EXISTS external_key text',
    'CREATE UNIQUE INDEX IF NOT EXISTS topics_external_key_idx ON topics(external_key) WHERE external_key IS NOT NULL',
    'ALTER TABLE topics ADD COLUMN IF NOT EXISTS owner_user_id text REFERENCES users(id) ON DELETE SET NULL',
  `CREATE TABLE IF NOT EXISTS plugin_instances (
  id text PRIMARY KEY,
  owner_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  label text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  desired_config jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  report jsonb NOT NULL DEFAULT '{}',
  last_seen_at timestamptz,
  revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE INDEX IF NOT EXISTS plugin_instances_owner_idx ON plugin_instances(owner_user_id)`,
    `CREATE TABLE IF NOT EXISTS plugin_bind_requests (
  id text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  device_id text NOT NULL,
  label text NOT NULL,
  plugin_version text NOT NULL,
  platform text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '[]',
  owner_user_id text REFERENCES users(id) ON DELETE SET NULL,
  instance_id text REFERENCES plugin_instances(id) ON DELETE SET NULL,
  desired_config jsonb,
  poll_hash text NOT NULL,
  credential_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  claimed_at timestamptz
)`,
    'CREATE INDEX IF NOT EXISTS plugin_bind_requests_expires_idx ON plugin_bind_requests(expires_at)',
    `CREATE TABLE IF NOT EXISTS sync_receipts (
      session_id text PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      source_key text NOT NULL UNIQUE,
      provider text NOT NULL,
      device_id text,
      source_fingerprint text,
      source_updated_at timestamptz,
      cursor integer NOT NULL DEFAULT 0,
      state text NOT NULL DEFAULT 'synced' CHECK (state IN ('synced', 'queued', 'failed', 'conflict', 'never')),
      last_error text,
      attempted_at timestamptz NOT NULL DEFAULT now(),
      confirmed_at timestamptz,
      deployment_version text,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    'CREATE INDEX IF NOT EXISTS sync_receipts_state_idx ON sync_receipts(state)',
    'ALTER TABLE sync_receipts ADD COLUMN IF NOT EXISTS snapshot_hash text',
  `CREATE TABLE IF NOT EXISTS import_compaction_receipts (
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  original_id text NOT NULL,
  role text NOT NULL,
  provider_timestamp timestamptz NOT NULL,
  content_sha256 text NOT NULL,
  removed boolean NOT NULL,
  PRIMARY KEY (session_id, ordinal)
)`,
  `CREATE TABLE IF NOT EXISTS session_presence (
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  reporter text NOT NULL,
  run_id text NOT NULL,
  state text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, reporter)
)`,

  ];
}

async function storeAdminToken(sql, token, source) {
  const salt = generateSalt();
  const tokenHash = await hashToken(token.trim(), salt);

  await sql`
    INSERT INTO ui_auth (id, token_hash, salt, source, created_at, updated_at)
    VALUES ('ui_1', ${tokenHash}, ${salt}, ${source}, now(), now())
    ON CONFLICT (id) DO UPDATE SET
      token_hash = EXCLUDED.token_hash,
      salt = EXCLUDED.salt,
      source = EXCLUDED.source,
      updated_at = now()
  `;
}

// VERSION accepts a release triple and optional prerelease identifiers.
// Compare decimal fields as integers, including e.g. rc.10 after rc.9.
function parts(version) {
  if (typeof version !== 'string' || version.length > 128) return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)*))?$/.exec(version);
  if (!match) return null;
  const identifiers = match[4]?.split('.') ?? [];
  if ([...match.slice(1, 4), ...identifiers].some(part => /^0\d+$/.test(part))) return null;
  return [...match.slice(1, 4), ...identifiers].map(part => /^\d+$/.test(part) ? BigInt(part) : part);
}

function newer(current, previous) {
  for (let i = 0; i < Math.min(current.length, previous.length); i++) {
    if (current[i] === previous[i]) continue;
    if (typeof current[i] !== typeof previous[i]) return typeof current[i] === 'string';
    return current[i] > previous[i];
  }
  if (current.length === previous.length) return false;
  if (current.length === 3 || previous.length === 3) return current.length === 3;
  return current.length > previous.length;
}

// A rollback keeps the most recent startup marker. Verification must use
// the exact ordering that decides whether startup queues a new alert.
function startupVersionCovers(recorded, running) {
  const marker = parts(recorded);
  const current = parts(running);
  return Boolean(marker && current && !newer(current, marker));
}

// Runs only from npm start. A build or preflight may write app_instance
// with the next release before the new process has ever started.
async function recordStartup(tx, version, group) {
  const current = parts(version);
  if (!current) return false;
  const [installed] = await tx`INSERT INTO notification_runtime(id,version)
    VALUES ('instance_1',${version}) ON CONFLICT(id) DO NOTHING RETURNING id`;
  if (installed) return false;
  const [runtime] = await tx`SELECT version FROM notification_runtime WHERE id='instance_1' FOR UPDATE`;
  const previous = parts(runtime.version);
  if (previous && !newer(current, previous)) return false;
  await tx`UPDATE notification_runtime SET version=${version} WHERE id='instance_1'`;
  if (!previous) return false;

  // Commit the version and one event per account together, even if several
  // replicas boot at once. Do not make any outbound request during startup.
  const [policy] = await tx`SELECT required_group FROM oidc_provider_settings WHERE id=1 FOR SHARE`;
  if (!policy) throw new Error('Cannot select upgrade recipients because the OIDC policy is missing.');
  if (process.env.PCP_OIDC_USE_ENV !== '1') group = policy.required_group ?? group;
  await tx`WITH opted AS MATERIALIZED (
      SELECT n.user_id,n.id,n.nickname,n.provider FROM notification_settings n
      JOIN users u ON u.id=n.user_id
      WHERE n.enabled AND 'pcp.upgraded'=ANY(n.subscriptions)
        AND (n.provider <> 'smtp' OR EXISTS (SELECT FROM notification_smtp_server WHERE id=1 AND encrypted_config IS NOT NULL))
        AND (${!group} OR u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)
      FOR SHARE OF n,u
    ), events AS MATERIALIZED (
      SELECT user_id,nextval('notification_event_id_seq') AS event_id FROM (SELECT DISTINCT user_id FROM opted) owners
    ), posted AS (
      INSERT INTO notification_inbox(user_id,event_id,kind,object_id)
      SELECT user_id,event_id,'pcp.upgraded',${version} FROM opted JOIN events USING(user_id)
        WHERE provider='web'
    )
    INSERT INTO notification_deliveries(user_id,device_id,device_nickname,event_id,kind,object_id)
    SELECT user_id,id,nickname,event_id,'pcp.upgraded',${version} FROM opted JOIN events USING(user_id)
      WHERE provider IN ('bark','smtp')`;
  return true;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.log(`${PROJECT} v${VERSION} deploy initialization skipped: DATABASE_URL is not configured.`);
    return;
  }

  const configuredAdminToken = (process.env.PCP_ADMIN_TOKEN || '').trim();
  if (configuredAdminToken && !validateAdminToken(configuredAdminToken)) {
    console.error(`${PROJECT} v${VERSION} deploy initialization failed: PCP_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters.`);
    process.exit(1);
  }

  const sql = postgres(databaseUrl, { connect_timeout: 10, max: 1 });
  try {
    for (const statement of schemaStatements(VERSION)) {
      await sql.unsafe(statement);
    }
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(21980, 30)`;
      const [installed] = await tx`SELECT 1 FROM schema_migrations WHERE version = '030_notifications'`;
      if (!installed) await tx.unsafe(await readFile(join(__dirname, '../drizzle/030_notifications.sql'), 'utf8'));
      const [historyInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '032_notification_history'`;
      if (!historyInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/032_notification_history.sql'), 'utf8'));
      const [connections] = await tx`SELECT 1 FROM schema_migrations WHERE version = '031_connections'`;
      if (!connections) await tx.unsafe(await readFile(join(__dirname, '../drizzle/031_connections.sql'), 'utf8'));
      const [devicesInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '033_notification_devices'`;
      if (!devicesInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/033_notification_devices.sql'), 'utf8'));
      const [taskVersionsInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '034_task_versions'`;
      if (!taskVersionsInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/034_task_versions.sql'), 'utf8'));
      const [writerLocksInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '035_session_writer_locks'`;
      if (!writerLocksInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/035_session_writer_locks.sql'), 'utf8'));
      const [contextInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '036_task_context'`;
      if (!contextInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/036_task_context.sql'), 'utf8'));
      const [launchInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '038_context_launch'`;
      if (!launchInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/038_context_launch.sql'), 'utf8'));
      const [continuations] = await tx`SELECT 1 FROM schema_migrations WHERE version = '039_session_continuations'`;
      if (!continuations) await tx.unsafe(await readFile(join(__dirname, '../drizzle/039_session_continuations.sql'), 'utf8'));
      const [spawns] = await tx`SELECT 1 FROM schema_migrations WHERE version = '040_session_spawns'`;
      if (!spawns) await tx.unsafe(await readFile(join(__dirname, '../drizzle/040_session_spawns.sql'), 'utf8'));
      const [delegations] = await tx`SELECT 1 FROM schema_migrations WHERE version = '041_task_delegations'`;
      if (!delegations) await tx.unsafe(await readFile(join(__dirname, '../drizzle/041_task_delegations.sql'), 'utf8'));
      const [bindings] = await tx`SELECT 1 FROM schema_migrations WHERE version = '042_session_bindings'`;
      if (!bindings) await tx.unsafe(await readFile(join(__dirname, '../drizzle/042_session_bindings.sql'), 'utf8'));
      const [approval] = await tx`SELECT 1 FROM schema_migrations WHERE version = '043_approval'`;
      if (!approval) await tx.unsafe(await readFile(join(__dirname, '../drizzle/043_approval.sql'), 'utf8'));
      const [approvalAuthority] = await tx`SELECT 1 FROM schema_migrations WHERE version = '044_approval_authority'`;
      if (!approvalAuthority) await tx.unsafe(await readFile(join(__dirname, '../drizzle/044_approval_authority.sql'), 'utf8'));
      const [approvalIds] = await tx`SELECT 1 FROM schema_migrations WHERE version = '045_approval_request_ids'`;
      if (!approvalIds) await tx.unsafe(await readFile(join(__dirname, '../drizzle/045_approval_request_ids.sql'), 'utf8'));
      const [sessionStats] = await tx`SELECT 1 FROM schema_migrations WHERE version = '046_session_stats'`;
      if (!sessionStats) await tx.unsafe(await readFile(join(__dirname, '../drizzle/046_session_stats.sql'), 'utf8'));
      const [components] = await tx`SELECT 1 FROM schema_migrations WHERE version = '047_component_preferences'`;
      if (!components) await tx.unsafe(await readFile(join(__dirname, '../drizzle/047_component_preferences.sql'), 'utf8'));
      const [statsTiming] = await tx`SELECT 1 FROM schema_migrations WHERE version = '048_session_stats_timing'`;
      if (!statsTiming) await tx.unsafe(await readFile(join(__dirname, '../drizzle/048_session_stats_timing.sql'), 'utf8'));
      const [sessionHealth] = await tx`SELECT 1 FROM schema_migrations WHERE version = '049_session_health'`;
      if (!sessionHealth) await tx.unsafe(await readFile(join(__dirname, '../drizzle/049_session_health.sql'), 'utf8'));
      const [taskAssets] = await tx`SELECT 1 FROM schema_migrations WHERE version = '050_task_assets'`;
      if (!taskAssets) await tx.unsafe(await readFile(join(__dirname, '../drizzle/050_task_assets.sql'), 'utf8'));
      const [conditionalRules] = await tx`SELECT 1 FROM schema_migrations WHERE version = '051_conditional_rules'`;
      if (!conditionalRules) await tx.unsafe(await readFile(join(__dirname, '../drizzle/051_conditional_rules.sql'), 'utf8'));
      const [notificationProviders] = await tx`SELECT 1 FROM schema_migrations WHERE version = '052_notification_providers'`;
      if (!notificationProviders) await tx.unsafe(await readFile(join(__dirname, '../drizzle/052_notification_providers.sql'), 'utf8'));
      const [taskBridges] = await tx`SELECT 1 FROM schema_migrations WHERE version = '053_task_bridges'`;
      if (!taskBridges) await tx.unsafe(await readFile(join(__dirname, '../drizzle/053_task_bridges.sql'), 'utf8'));
      const [sitePreferences] = await tx`SELECT 1 FROM schema_migrations WHERE version = '054_site_settings'`;
      if (!sitePreferences) await tx.unsafe(await readFile(join(__dirname, '../drizzle/054_site_settings.sql'), 'utf8'));
      const [statsDetails] = await tx`SELECT 1 FROM schema_migrations WHERE version = '055_session_stats_details'`;
      if (!statsDetails) await tx.unsafe(await readFile(join(__dirname, '../drizzle/055_session_stats_details.sql'), 'utf8'));
      const [taskAssetVersions] = await tx`SELECT 1 FROM schema_migrations WHERE version = '056_task_asset_versions'`;
      if (!taskAssetVersions) await tx.unsafe(await readFile(join(__dirname, '../drizzle/056_task_asset_versions.sql'), 'utf8'));
      for (const name of ['057_remembered_devices', '058_recovery_login', '059_oidc_provider', '060_service_diagnostics', '061_device_maintenance', '062_task_rule_decisions',
        '063_context_retrievals', '064_notification_subscribers', '065_rule_evidence',
        '066_markdown_conditional_rules', '067_task_grouping', '068_chatgpt_import', '069_approval_branch_numbers',
        '070_approval_html_previews', '071_approval_preview_projects']) {
        const [installed] = await tx`SELECT 1 FROM schema_migrations WHERE version=${name}`;
        if (!installed) await tx.unsafe(await readFile(join(__dirname, '../drizzle', name + '.sql'), 'utf8'));
      }
      const [pluginUpdatesInstalled] = await tx`SELECT 1 FROM schema_migrations WHERE version = '037_plugin_outdated_notifications'`;
      if (!pluginUpdatesInstalled) await tx.unsafe(await readFile(join(__dirname, '../drizzle/037_plugin_outdated_notifications.sql'), 'utf8'));
    });

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('001_initial', 'initial_schema')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('011_identity', 'oidc_users_identities_claims_session_ownership')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('012_service_sync', 'service_credentials_turn_grants_synced_turns')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('013_projects', 'projects_workspaces_aliases_sync_conflicts_merge_tasks')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('016_message_sync_keys', 'legacy_identity_ledger_v1'), ('015_attachments', 'session_scoped_sanitized_media_v1'), ('014_broker', 'credential_kinds_broker_grants_replay_ledger')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('017_tasks', 'sprint_board_tasks_projects_resources_session_task')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('018_task_attributes', 'session_agent_device_task_external_key')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('019_access_codes', 'temporary_bind_sync_access_links')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('020_session_task_topic_invariant', 'session_task_topic_sync_triggers')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`
      INSERT INTO schema_migrations (version, checksum)
      VALUES ('021_priority_optional', 'tasks_priority_nullable_default_unset'), ('022_session_presence', 'session_reporter_leases'), ('023_import_compaction_receipts', 'mirror_replay_fingerprints'), ('024_user_picture', 'oidc_profile_picture'), ('025_board_ownership', 'member_work_items'), ('026_sync_receipts', 'durable_server_confirmed_sync_receipts'), ('027_plugin_instances', 'owner_scoped_pull_only_plugin_settings'), ('028_plugin_bind_requests', 'short_lived_user_approved_device_binding'), ('029_plugin_unknown_model', 'model_and_reasoning_are_unknown_and_local')
      ON CONFLICT (version) DO NOTHING
    `;

    await sql`UPDATE plugin_instances SET desired_config = desired_config || '{"model":null,"reasoning_effort":null}'::jsonb WHERE desired_config->'model' IS DISTINCT FROM 'null'::jsonb OR desired_config->'reasoning_effort' IS DISTINCT FROM 'null'::jsonb`;
    await sql`UPDATE plugin_bind_requests SET desired_config = desired_config || '{"model":null,"reasoning_effort":null}'::jsonb WHERE desired_config IS NOT NULL AND (desired_config->'model' IS DISTINCT FROM 'null'::jsonb OR desired_config->'reasoning_effort' IS DISTINCT FROM 'null'::jsonb)`;

    // One-time correction (migration 005): migration 003 backfilled pre-existing
    // credentials as 'user', which preserved them forever. The default is to
    // rotate the deploy token each deploy; only a Settings-set token (tagged
    // 'user' AFTER this point) is preserved. Runs exactly once per database.
    await sql`
      WITH applied AS (
        INSERT INTO schema_migrations (version, checksum)
        VALUES ('005_default_token_rotates', 'reset_legacy_user_source')
        ON CONFLICT (version) DO NOTHING
        RETURNING version
      )
      UPDATE ui_auth SET source = 'deploy', updated_at = now()
      WHERE source = 'user' AND EXISTS (SELECT 1 FROM applied)
    `;

    const [existingCredential] = await sql`SELECT source FROM ui_auth WHERE id = 'ui_1' LIMIT 1`;
    const existingSource = existingCredential ? existingCredential.source : null;

    if (configuredAdminToken) {
      // The environment variable owns the credential; reconcile it every deploy.
      await storeAdminToken(sql, configuredAdminToken, 'env');
      console.log(`${PROJECT} v${VERSION} deploy initialization: database ready; admin token loaded from PCP_ADMIN_TOKEN.`);
    } else if (existingSource === 'user') {
      // The admin set their own token in Settings; never auto-rotate it.
      console.log(`${PROJECT} v${VERSION} deploy initialization: database ready; a Settings-set (user-owned) admin token is in effect and was NOT rotated. Clear it in Settings, or unset PCP_ADMIN_TOKEN, to resume per-deploy rotation.`);
    } else {
      // No PCP_ADMIN_TOKEN and no user-set token: generate a fresh deploy token
      // for this deploy so an old deploy token is never reused. Printed once.
      const generatedToken = generateToken();
      await storeAdminToken(sql, generatedToken, 'deploy');
      logGeneratedAdminToken(
        generatedToken,
        existingCredential
          ? 'PCP_ADMIN_TOKEN is not configured and no user-set token exists, so a fresh admin token was generated for this deploy. The previous deploy token no longer works.'
          : 'PCP_ADMIN_TOKEN was not configured and the database did not have an admin credential.',
      );
    }

    await sql.begin(async tx => {
      await tx`
        INSERT INTO app_instance (id, initialized_at, version)
        VALUES ('instance_1', now(), ${VERSION})
        ON CONFLICT (id) DO UPDATE SET
          initialized_at = COALESCE(app_instance.initialized_at, EXCLUDED.initialized_at),
          version = EXCLUDED.version
      `;
      if (process.argv.includes('--startup')) {
        await recordStartup(tx, VERSION, process.env.PCP_OIDC_REQUIRED_GROUP?.trim() || '');
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

module.exports = { recordStartup, startupVersionCovers };
if (require.main === module) main().catch((error) => {
  const message = error instanceof Error ? error.message : 'unknown error';
  console.error(`${PROJECT} v${VERSION} deploy initialization failed: database bootstrap / build-start initialization - ${message}`);
  process.exit(1);
});
