-- A pending browser has no plugin instance, member session or usable import token.
-- The hashes and the approval are consumed together when the browser polls.
CREATE TABLE IF NOT EXISTS web_plugin_pairings (
  pair_id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{0,47}$'),
  credential_hash text NOT NULL UNIQUE CHECK (credential_hash ~ '^[a-f0-9]{64}$'),
  device_hash text NOT NULL UNIQUE CHECK (device_hash ~ '^[a-f0-9]{64}$'),
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  approved_session_hash text REFERENCES web_sessions(id_hash) ON DELETE CASCADE,
  approved_at timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 4),
  next_poll_at timestamptz,
  poll_interval integer NOT NULL DEFAULT 5 CHECK (poll_interval BETWEEN 5 AND 60),
  CHECK ((owner_id IS NULL) = (approved_at IS NULL) AND
         (approved_session_hash IS NULL) = (approved_at IS NULL))
);
CREATE INDEX IF NOT EXISTS web_plugin_pairings_expiry ON web_plugin_pairings(expires_at);

INSERT INTO schema_migrations(version,checksum) VALUES ('076_web_plugin_pairings','web_plugin_pairings_v1')
  ON CONFLICT DO NOTHING;
