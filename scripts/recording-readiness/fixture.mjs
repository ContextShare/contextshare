import Database from 'better-sqlite3';

export const asOf = '2026-12-12T12:00:00Z';

// Narrow projections of PCP tables, not migrations. No credential material.
export function syntheticBackup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE tasks(id TEXT PRIMARY KEY, parent_id TEXT, owner_user_id TEXT, completed INTEGER);
    INSERT INTO tasks VALUES
      ('root', NULL, 'alice', 0), ('old-child', 'root', 'alice', 1), ('other', NULL, 'bob', 0);
    CREATE TABLE sessions(id TEXT PRIMARY KEY, owner_user_id TEXT, class TEXT, task_id TEXT,
      device_id TEXT, agent_name TEXT, external_key TEXT UNIQUE, archived INTEGER, mode TEXT);
    INSERT INTO sessions VALUES
      ('original', 'alice', 'trusted', 'root', 'desk', 'codex', 'desk:codex:00000000-0000-4000-8000-000000000001', 0, 'wild'),
      ('copy', 'alice', 'trusted', 'root', 'vm', 'codex', 'vm:codex:00000000-0000-4000-8000-000000000001', 1, 'wild'),
      ('other-owner', 'bob', 'trusted', 'other', 'remote', 'codex', 'remote:codex:00000000-0000-4000-8000-000000000001', 0, 'wild'),
      ('other-agent', 'alice', 'trusted', 'root', 'desk', 'claude', 'desk:claude:00000000-0000-4000-8000-000000000001', 0, 'wild'),
      ('resumed', 'alice', 'trusted', 'old-child', 'vm', 'opencode', 'vm:opencode:ses_fresh', 1, 'locked'),
      ('imported', NULL, 'unattributed', NULL, NULL, NULL, NULL, 0, 'exact'),
      ('opaque', 'alice', 'trusted', 'root', 'desk', 'codex', 'noncanonical', 0, 'wild'),
      ('alternate', 'alice', 'trusted', 'root', 'desk', 'opencode', 'desk:opencode:ses_local', 0, 'wild'),
      ('clean', 'alice', 'trusted', 'root', 'desk', 'codex', 'desk:codex:00000000-0000-4000-8000-000000000002', 0, 'wild');
    CREATE TABLE session_continuations(destination_id TEXT PRIMARY KEY, source_id TEXT,
      parent_id TEXT, owner_user_id TEXT, platform TEXT, created_at TEXT);
    INSERT INTO session_continuations VALUES
      ('resumed', 'original', 'root', 'alice', 'linux', '2026-12-01T00:00:00Z');
    CREATE TABLE session_links(id TEXT PRIMARY KEY, session_a TEXT, session_b TEXT);
    INSERT INTO session_links VALUES ('relationship', 'imported', 'original');
    CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT, ordinal INTEGER, external_message_id TEXT,
      role TEXT, content TEXT, provider_timestamp TEXT, observed_at TEXT, metadata_json TEXT,
      UNIQUE(session_id, ordinal));
    INSERT INTO messages SELECT 'msg-' || id, id, 1, 'event-1', 'user', 'fixture text ' || id,
      '2026-11-30T10:00:00Z', '2026-12-01T01:00:00Z', '{}' FROM sessions;
    INSERT INTO messages VALUES
      ('correct', 'original', 4, 'event-4', 'correction', 'synthetic correction',
       '2026-12-01T00:05:00Z', '2026-12-01T01:02:00Z', '{"corrects_message_id":"answer"}'),
      ('answer', 'original', 2, 'event-2', 'assistant', 'synthetic answer',
       '2026-11-30T10:01:00Z', '2026-12-01T01:01:00Z', '{"model":"fixture"}');
    CREATE TABLE sync_receipts(session_id TEXT PRIMARY KEY, device_id TEXT, state TEXT, confirmed_at TEXT);
    INSERT INTO sync_receipts VALUES ('clean', 'desk', 'synced', '2026-12-12T11:55:00Z');
  `);
  seedAccess(db);
  db.pragma('query_only = ON');
  return db;
}

function seedAccess(db) {
  db.exec(`
    CREATE TABLE plugin_instances(id TEXT PRIMARY KEY, owner_user_id TEXT, device_id TEXT,
      client_type TEXT, purpose TEXT, scope_session_id TEXT, credential_expires_at TEXT,
      revoked INTEGER, report TEXT, desired_config TEXT);
    INSERT INTO plugin_instances VALUES
      ('current', 'alice', 'desk', 'plugin', 'upload', NULL, '2027-01-01', 0,
       '{"plugin_version":"0.4.11","sync_pending":0}', '{"sync_enabled":true}'),
      ('old', 'alice', 'vm', 'plugin', 'upload', NULL, '2027-01-01', 0,
       '{"plugin_version":"0.4.9","sync_pending":3}', '{"sync_enabled":true}'),
      ('unknown', 'bob', 'remote', 'helper', 'upload', NULL, '2027-01-01', 0, '{}', '{}'),
      ('direct', 'alice', 'tablet', 'manual', 'upload', 'original', '2026-12-13', 0, '{}', '{}'),
      ('handoff', 'alice', 'tablet', 'manual', 'resume', 'original', '2026-12-13', 0, '{}', '{}'),
      ('retired', 'alice', 'laptop', 'plugin', 'upload', NULL, '2027-01-01', 1, '{}', '{}');
    CREATE TABLE connection_sessions(instance_id TEXT, session_id TEXT, purpose TEXT, local_key TEXT,
      expires_at TEXT, PRIMARY KEY(instance_id, session_id, purpose), UNIQUE(instance_id, local_key));
    INSERT INTO connection_sessions SELECT 'current', id, 'upload', external_key, NULL FROM sessions
      WHERE id IN ('original', 'other-agent', 'clean', 'alternate');
    INSERT INTO connection_sessions VALUES
      ('old', 'alternate', 'upload', 'vm:codex:00000000-0000-4000-8000-000000000003', '2026-12-13'),
      ('old', 'original', 'resume', NULL, '2026-12-13'),
      ('old', 'clean', 'upload', 'vm:codex:00000000-0000-4000-8000-000000000004', '2026-12-12T12:00:00Z'),
      ('retired', 'clean', 'upload', NULL, NULL);
    CREATE TABLE session_tokens(id TEXT PRIMARY KEY, session_id TEXT, revoked INTEGER, expires_at TEXT);
    INSERT INTO session_tokens VALUES ('tok_old', 'original', 0, NULL),
      ('resume_read', 'original', 0, '2026-12-12T12:30:00Z'), ('tok_disabled', 'copy', 1, NULL);
    CREATE TABLE scoped_tokens(id TEXT PRIMARY KEY, scope TEXT, session_id TEXT, revoked INTEGER, expires_at TEXT);
    INSERT INTO scoped_tokens VALUES ('manager', 'global', NULL, 0, NULL), ('single', 'session', 'clean', 0, '2026-01-01');
    CREATE TABLE access_codes(id TEXT PRIMARY KEY, session_id TEXT, revoked INTEGER, expires_at TEXT, last_used_at TEXT);
    INSERT INTO access_codes VALUES ('recent', 'original', 0, '2026-12-13', '2026-12-12T11:30:00Z'),
      ('idle', 'imported', 0, '2026-12-13', '2026-12-12T10:59:59Z');
    CREATE TABLE task_context_grants(instance_id TEXT, session_id TEXT, run_id TEXT, expires_at TEXT);
    INSERT INTO task_context_grants VALUES ('current', 'clean', 'run', '2026-12-12T12:05:00Z');
  `);
}
