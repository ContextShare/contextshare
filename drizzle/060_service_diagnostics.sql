-- Keep deployment diagnostics separate from public site preferences.
CREATE TABLE IF NOT EXISTS service_diagnostics (
  id integer PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL,
  first_admin_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

-- Install both triggers before looking for past logins. Their DDL locks
-- prevent a successful login slipping between the backfill and activation.
CREATE OR REPLACE FUNCTION pcp_finish_diagnostic_setup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'web_sessions' THEN
    IF NOT EXISTS (SELECT FROM users WHERE id = NEW.user_id AND is_admin) THEN
      RETURN NEW;
    END IF;
  END IF;
  UPDATE service_diagnostics SET enabled = false, first_admin_at = clock_timestamp(), revision = revision + 1
    WHERE id = 1 AND first_admin_at IS NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_finish_diagnostic_setup
  AFTER INSERT ON web_sessions FOR EACH ROW WHEN (NEW.auth_method = 'oidc')
  EXECUTE FUNCTION pcp_finish_diagnostic_setup();
CREATE OR REPLACE TRIGGER pcp_finish_diagnostic_setup
  AFTER UPDATE OF last_used_at ON ui_auth FOR EACH ROW
  WHEN (NEW.id = 'ui_1' AND NEW.last_used_at IS NOT NULL)
  EXECUTE FUNCTION pcp_finish_diagnostic_setup();

-- Credential creation, rotation and ordinary member activity are not sign-ins
-- by an administrator. On upgrades use the earliest surviving evidence.
WITH history AS (
  SELECT LEAST(
    (SELECT last_used_at FROM ui_auth WHERE id = 'ui_1'),
    (SELECT min(last_login_at) FROM users WHERE is_admin),
    (SELECT min(w.created_at) FROM web_sessions w JOIN users u ON u.id = w.user_id
       WHERE u.is_admin AND w.auth_method = 'oidc'),
    (SELECT min(created_at) FROM events WHERE action = 'auth.login'
       AND details_json->>'is_admin' = 'true' AND COALESCE(details_json->>'method','oidc') = 'oidc')
  ) AS first_admin_at
)
INSERT INTO service_diagnostics(id, enabled, first_admin_at)
  SELECT 1, first_admin_at IS NULL, first_admin_at FROM history
  ON CONFLICT DO NOTHING;
INSERT INTO schema_migrations(version, checksum)
  VALUES ('060_service_diagnostics','service_diagnostics_v1') ON CONFLICT DO NOTHING;
