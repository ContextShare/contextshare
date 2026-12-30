'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Next moves this module into server chunks. The CLI can run independently
// of the working directory, while the traced server files live at app root.
const directory = process.env.NEXT_RUNTIME === 'nodejs'
  ? join(process.cwd(), 'drizzle')
  : join(__dirname, '../drizzle');

// Only these historical files are simple, repeatable DDL. Keep triggers,
// one-time updates and grouped migration receipts outside this reader.
/**
 * @param {string} name
 * @param {number} count
 * @returns {string[]}
 */
function additiveSchema(name, count) {
  let sql;
  try {
    sql = readFileSync(join(directory, name + '.sql'), 'utf8');
  } catch (cause) {
    throw new Error('Cannot bootstrap database schema. Failed to read ' + name + '.sql. ' + cause, { cause });
  }
  // Header comments can contain semicolons. Each DDL statement ends its
  // line with one, including adjacent indexes without a blank line.
  const statements = sql.replace(/^(?:--[^\n]*\n)+/, '').trim().split(/;(?=\r?\n|$)/).map(s => s.trim());
  const additive = /^(?:CREATE (?:TABLE|(?:UNIQUE )?INDEX) IF NOT EXISTS \w+ |ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ )/;
  if (statements.pop() !== '' || statements.length !== count ||
      statements.some(s => !additive.test(s) || /;|--|\/\*|\$/.test(s))) {
    throw new Error('Cannot bootstrap database schema. Expected ' + count + ' additive statements in ' + name + '.sql.');
  }
  return statements;
}

const IDENTITY_SCHEMA_STATEMENTS = additiveSchema('0011_identity', 17);
const SERVICE_SCHEMA_STATEMENTS = additiveSchema('0012_service_sync', 6);
const PROJECT_SCHEMA_STATEMENTS = additiveSchema('0013_projects', 18);
const BROKER_SCHEMA_STATEMENTS = additiveSchema('0014_broker', 9);
const TASK_SCHEMA_STATEMENTS = additiveSchema('0017_tasks', 10);
const TASK_ATTR_SCHEMA_STATEMENTS = additiveSchema('0018_task_attributes', 5);
const ACCESS_CODE_SCHEMA_STATEMENTS = additiveSchema('019_access_codes', 4);
const SYNC_RECEIPT_SCHEMA_STATEMENTS = additiveSchema('026_sync_receipts', 2);
const PLUGIN_BIND_SCHEMA_STATEMENTS = additiveSchema('028_plugin_bind_requests', 2);

/**
 * Migration 020 (invariant): a session's category always follows its parent
 * task's category, and vice versa. Triggers (not plain CREATE TABLE/INDEX), so
 * they are kept out of the additive drift check.
 */
const SESSION_TASK_TOPIC_INVARIANT_STATEMENTS = [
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
];

/**
 * Migration 021 (priority optional): priority is nullable (empty = unset).
 * The one-time `UPDATE tasks SET priority = 3` is applied by the migration
 * itself, not here, so re-running the bootstrap never clobbers user changes.
 */
const PRIORITY_OPTIONAL_SCHEMA_STATEMENTS = [
  'ALTER TABLE tasks ALTER COLUMN priority DROP NOT NULL',
  'ALTER TABLE tasks ALTER COLUMN priority SET DEFAULT NULL',
];

const BOARD_OWNERSHIP_STATEMENTS = [
  'ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner_user_id text REFERENCES users(id) ON DELETE SET NULL',
  'ALTER TABLE topics ADD COLUMN IF NOT EXISTS owner_user_id text REFERENCES users(id) ON DELETE SET NULL',
];

const PLUGIN_INSTANCE_SCHEMA_STATEMENTS = [
  `ALTER TABLE sync_receipts ADD COLUMN IF NOT EXISTS snapshot_hash text`,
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
];

const media = [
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
];

const ledger = `CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now(),
    checksum text
  )`;
const topicKey = 'ALTER TABLE topics ADD COLUMN IF NOT EXISTS external_key text';
const sessionKey = 'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS external_key text';
const topicIndex = 'CREATE UNIQUE INDEX IF NOT EXISTS topics_external_key_idx ON topics(external_key) WHERE external_key IS NOT NULL';
const sessionIndex = 'CREATE UNIQUE INDEX IF NOT EXISTS sessions_external_key_idx ON sessions(external_key) WHERE external_key IS NOT NULL';
const picture = 'ALTER TABLE users ADD COLUMN IF NOT EXISTS picture_url text';

/**
 * Keep the legacy startup order and fresh-install constraints of each caller.
 * Setup has inline UNIQUE keys. Deploy installs the partial indexes later.
 * @param {string} version
 * @param {'setup'|'deploy'} mode
 */
function schemaStatements(version, mode) {
  const deploy = mode === 'deploy';
  const appVersionSql = version.replace(/'/g, "''");
  const externalKey = deploy ? '' : 'external_key text UNIQUE,';
  const [users, ...identities] = IDENTITY_SCHEMA_STATEMENTS;
  const [tasksOwner, topicsOwner] = BOARD_OWNERSHIP_STATEMENTS;
  const [snapshot, ...plugins] = PLUGIN_INSTANCE_SCHEMA_STATEMENTS;
  return [
    `CREATE TABLE IF NOT EXISTS app_instance (
      id text PRIMARY KEY DEFAULT 'instance_1',
      created_at timestamptz NOT NULL DEFAULT now(),
      initialized_at timestamptz,
      version text NOT NULL DEFAULT '${appVersionSql}'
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
      ${externalKey}
      title text NOT NULL,
      description text,
      archived boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id text PRIMARY KEY,
      ${externalKey}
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
    ...(deploy ? [ledger] : []),
    // Defensive upgrade for deployments initialized before token expiration existed.
    'ALTER TABLE session_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz',
    // Admin credential provenance. Added nullable so pre-existing credentials can
    // be marked 'user' (never auto-rotated) instead of being treated as a
    // deploy-generated token that the next deploy would replace.
    'ALTER TABLE ui_auth ADD COLUMN IF NOT EXISTS source text',
    "UPDATE ui_auth SET source = 'user' WHERE source IS NULL",
    // Allow uncategorized sessions (and their messages) to have no topic.
    'ALTER TABLE sessions ALTER COLUMN topic_id DROP NOT NULL',
    'ALTER TABLE messages ALTER COLUMN topic_id DROP NOT NULL',
    // Public read-only sharing of a session.
    'ALTER TABLE sessions ADD COLUMN IF NOT EXISTS public boolean NOT NULL DEFAULT false',
    // Recording mode the agent is told to honor (wild = may redact, exact = verbatim).
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'wild'",
    ...(deploy ? [] : [topicKey, sessionKey, ledger]),
    'CREATE INDEX IF NOT EXISTS messages_session_id_idx ON messages(session_id)',
    'CREATE INDEX IF NOT EXISTS messages_topic_id_idx ON messages(topic_id)',
    'CREATE INDEX IF NOT EXISTS sessions_topic_id_idx ON sessions(topic_id)',
    'CREATE INDEX IF NOT EXISTS session_tokens_hash_idx ON session_tokens(token_prefix)',
    'CREATE INDEX IF NOT EXISTS session_tokens_session_id_idx ON session_tokens(session_id)',
    'CREATE INDEX IF NOT EXISTS events_session_id_idx ON events(session_id)',
    'CREATE INDEX IF NOT EXISTS events_created_at_idx ON events(created_at)',
    'CREATE INDEX IF NOT EXISTS compactions_session_id_idx ON compactions(session_id)',
    ...(deploy ? [] : [topicIndex, sessionIndex]),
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
    users, ...(deploy ? [picture, ...identities] : [...identities, picture]),
    ...SERVICE_SCHEMA_STATEMENTS,
    ...PROJECT_SCHEMA_STATEMENTS,
    ...BROKER_SCHEMA_STATEMENTS,
    ...(deploy ? media : []),
    ...TASK_SCHEMA_STATEMENTS,
    ...TASK_ATTR_SCHEMA_STATEMENTS,
    ...ACCESS_CODE_SCHEMA_STATEMENTS,
    ...SESSION_TASK_TOPIC_INVARIANT_STATEMENTS,
    ...PRIORITY_OPTIONAL_SCHEMA_STATEMENTS,
    tasksOwner, ...(deploy ? [sessionKey, sessionIndex, topicKey, topicIndex] : []), topicsOwner,
    ...(deploy
      ? [...plugins, ...PLUGIN_BIND_SCHEMA_STATEMENTS, ...SYNC_RECEIPT_SCHEMA_STATEMENTS, snapshot]
      : [...SYNC_RECEIPT_SCHEMA_STATEMENTS, ...PLUGIN_INSTANCE_SCHEMA_STATEMENTS, ...PLUGIN_BIND_SCHEMA_STATEMENTS]),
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
    ...(deploy ? [] : media),
  ];
}

// This order is deliberate. Notification history precedes connections, and
// notification reconciliation (037) runs after all other file migrations.
const migrations = [
  '030_notifications', '032_notification_history', '031_connections', '033_notification_devices',
  '034_task_versions', '035_session_writer_locks', '036_task_context',
  '038_context_launch', '039_session_continuations', '040_session_spawns', '041_task_delegations',
  '042_session_bindings', '043_approval', '044_approval_authority', '045_approval_request_ids',
  '046_session_stats', '047_component_preferences', '048_session_stats_timing', '049_session_health',
  '050_task_assets', '051_conditional_rules', '052_notification_providers', '053_task_bridges',
  '054_site_settings', '055_session_stats_details', '056_task_asset_versions', '057_remembered_devices',
  '058_recovery_login', '059_oidc_provider', '060_service_diagnostics', '061_device_maintenance',
  '062_task_rule_decisions', '063_context_retrievals', '064_notification_subscribers', '065_rule_evidence',
  '066_markdown_conditional_rules', '067_task_grouping', '068_chatgpt_import', '069_approval_branch_numbers',
  '070_approval_html_previews', '071_approval_preview_projects', '072_chatgpt_web_history',
  '073_chatgpt_web_groups', '074_approval_auto_policy', '037_plugin_outdated_notifications',
];

/**
 * The caller supplies one transaction for the lock, every check and every file.
 * Each SQL file writes its own receipt. A failed read or statement must roll back.
 * @param {(query: string) => PromiseLike<unknown>} execute
 * @param {(name: string) => PromiseLike<boolean>} installed
 * @param {(name: string) => PromiseLike<string>} read
 */
async function applyMigrations(execute, installed, read) {
  await execute('SELECT pg_advisory_xact_lock(21980, 30)');
  for (const name of migrations) {
    if (!await installed(name)) await execute(await read(name));
  }
}

// Migration 005 corrects only legacy credentials misclassified by 003. The
// same statement records the migration and performs the one-time correction.
const rotateLegacyToken = `WITH applied AS (
  INSERT INTO schema_migrations (version, checksum)
  VALUES ('005_default_token_rotates', 'reset_legacy_user_source')
  ON CONFLICT (version) DO NOTHING
  RETURNING version
)
UPDATE ui_auth SET source = 'deploy', updated_at = now()
WHERE source = 'user' AND EXISTS (SELECT 1 FROM applied)`;

/** @param {'setup'|'deploy'} mode */
function schemaHistory(mode) {
  // These are fixed SQL tuples, never request or environment values. Preserve
  // the original statement boundaries for the grouped historical receipts.
  const record = values => `INSERT INTO schema_migrations (version, checksum)
    VALUES ${values} ON CONFLICT (version) DO NOTHING`;
  return [
    record("('001_initial', 'initial_schema')"),
    ...(mode === 'setup' ? [
      record("('002_agent_recording', 'compactions_and_token_expiration')"),
      record("('003_admin_token_source', 'ui_auth_source_provenance')"),
      record("('004_optional_topic', 'nullable_session_and_message_topic')"),
      rotateLegacyToken,
      record("('006_public_session', 'session_public_sharing')"),
      record("('007_session_mode', 'session_recording_mode')"),
      record("('008_scoped_tokens', 'unified_scoped_token_layer')"),
      record("('009_session_links', 'session_to_session_links')"),
      record("('010_external_session_keys', 'stable_external_topic_and_session_keys')"),
    ] : []),
    record("('011_identity', 'oidc_users_identities_claims_session_ownership')"),
    record("('012_service_sync', 'service_credentials_turn_grants_synced_turns')"),
    record("('013_projects', 'projects_workspaces_aliases_sync_conflicts_merge_tasks')"),
    record(`('016_message_sync_keys', 'legacy_identity_ledger_v1'),
      ('015_attachments', 'session_scoped_sanitized_media_v1'),
      ('014_broker', 'credential_kinds_broker_grants_replay_ledger')`),
    record("('017_tasks', 'sprint_board_tasks_projects_resources_session_task')"),
    record("('018_task_attributes', 'session_agent_device_task_external_key')"),
    record("('019_access_codes', 'temporary_bind_sync_access_links')"),
    record("('020_session_task_topic_invariant', 'session_task_topic_sync_triggers')"),
    record(`('021_priority_optional', 'tasks_priority_nullable_default_unset'),
      ('022_session_presence', 'session_reporter_leases'),
      ('023_import_compaction_receipts', 'mirror_replay_fingerprints'),
      ('024_user_picture', 'oidc_profile_picture'), ('025_board_ownership', 'member_work_items'),
      ('026_sync_receipts', 'durable_server_confirmed_sync_receipts'),
      ('027_plugin_instances', 'owner_scoped_pull_only_plugin_settings'),
      ('028_plugin_bind_requests', 'short_lived_user_approved_device_binding'),
      ('029_plugin_unknown_model', 'model_and_reasoning_are_unknown_and_local')`),
    `UPDATE plugin_instances SET desired_config = desired_config || '{"model":null,"reasoning_effort":null}'::jsonb
      WHERE desired_config->'model' IS DISTINCT FROM 'null'::jsonb OR desired_config->'reasoning_effort' IS DISTINCT FROM 'null'::jsonb`,
    `UPDATE plugin_bind_requests SET desired_config = desired_config || '{"model":null,"reasoning_effort":null}'::jsonb
      WHERE desired_config IS NOT NULL AND (desired_config->'model' IS DISTINCT FROM 'null'::jsonb OR desired_config->'reasoning_effort' IS DISTINCT FROM 'null'::jsonb)`,
    ...(mode === 'deploy' ? [rotateLegacyToken] : []),
  ];
}

module.exports = {
  schemaStatements, migrations, applyMigrations, schemaHistory,
  IDENTITY_SCHEMA_STATEMENTS, SERVICE_SCHEMA_STATEMENTS, PROJECT_SCHEMA_STATEMENTS, BROKER_SCHEMA_STATEMENTS,
  TASK_SCHEMA_STATEMENTS, TASK_ATTR_SCHEMA_STATEMENTS, ACCESS_CODE_SCHEMA_STATEMENTS,
  SESSION_TASK_TOPIC_INVARIANT_STATEMENTS, PRIORITY_OPTIONAL_SCHEMA_STATEMENTS, BOARD_OWNERSHIP_STATEMENTS,
  PLUGIN_INSTANCE_SCHEMA_STATEMENTS, PLUGIN_BIND_SCHEMA_STATEMENTS, SYNC_RECEIPT_SCHEMA_STATEMENTS,
};
