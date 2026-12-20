-- The operator pins the issuer and callback. A replacement client must
-- complete its own PKCE sign-in before it can replace the active settings.
CREATE TABLE IF NOT EXISTS oidc_provider_settings (
  id integer PRIMARY KEY CHECK (id=1),
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  encrypted_config text,
  -- Match the existing users.groups_json representation for row-level checks.
  required_group text,
  CONSTRAINT active_provider_group CHECK ((encrypted_config IS NULL) = (required_group IS NULL)),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO oidc_provider_settings(id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS oidc_provider_trials (
  cookie_hash text PRIMARY KEY,
  browser_hash text NOT NULL REFERENCES web_sessions(id_hash) ON DELETE CASCADE,
  revision integer NOT NULL,
  state text NOT NULL,
  nonce text NOT NULL,
  verifier text NOT NULL,
  encrypted_config text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oidc_provider_trials_expiry_idx ON oidc_provider_trials(expires_at);
INSERT INTO schema_migrations(version,checksum) VALUES ('059_oidc_provider','oidc_provider_v1')
  ON CONFLICT DO NOTHING;
