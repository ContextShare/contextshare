-- One optional credential per user. The UUID is a public selector and a
-- compare-and-swap revision. The rest of the token never enters the database.
CREATE TABLE IF NOT EXISTS user_recovery_tokens (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision uuid NOT NULL UNIQUE,
  token_hash text NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  failed_since timestamptz,
  failures smallint NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 8),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '720 hours')
);

-- Never grant new rights to a previously issued token or recovery session.
-- This also retires them when an admin loses that role.
CREATE OR REPLACE FUNCTION pcp_revoke_changed_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM user_recovery_tokens WHERE user_id = NEW.id;
  DELETE FROM web_sessions WHERE user_id = NEW.id AND auth_method = 'recovery';
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_revoke_changed_recovery
  AFTER UPDATE OF oidc_issuer, oidc_sub, is_admin ON users
  FOR EACH ROW WHEN (OLD.oidc_issuer IS DISTINCT FROM NEW.oidc_issuer
    OR OLD.oidc_sub IS DISTINCT FROM NEW.oidc_sub OR OLD.is_admin IS DISTINCT FROM NEW.is_admin)
  EXECUTE FUNCTION pcp_revoke_changed_recovery();

INSERT INTO schema_migrations(version, checksum)
  VALUES ('058_recovery_login','personal_recovery_login_v1') ON CONFLICT DO NOTHING;
