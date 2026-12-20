-- Browser IDs identify rows in the owner's device list. They never authenticate
-- a request. Existing sign-ins keep their original fixed expiry.
ALTER TABLE web_sessions
  ADD COLUMN IF NOT EXISTS device_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS device_label text NOT NULL DEFAULT 'Browser',
  ADD COLUMN IF NOT EXISTS auth_method text NOT NULL DEFAULT 'oidc'
    CHECK (auth_method IN ('oidc','recovery')),
  ADD COLUMN IF NOT EXISTS remember_hours integer NOT NULL DEFAULT 0
    CHECK (remember_hours IN (0,12,24,48,72));
CREATE UNIQUE INDEX IF NOT EXISTS web_sessions_device_id_idx ON web_sessions (device_id);

-- Apply the limits to every writer, including renewal after a concurrent request.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname='web_sessions_lifetime_check'
                 AND conrelid='web_sessions'::regclass) THEN
    ALTER TABLE web_sessions ADD CONSTRAINT web_sessions_lifetime_check CHECK (
      (auth_method='oidc' AND remember_hours=0) OR
      (auth_method='recovery' AND remember_hours=0 AND expires_at<=created_at+interval '1 hour') OR
      (auth_method='oidc' AND remember_hours>0 AND last_seen_at IS NOT NULL
       AND expires_at<=created_at+interval '720 hours'
       AND expires_at<=last_seen_at+remember_hours*interval '1 hour')
    );
  END IF;
END $$;

-- The OIDC callback reads this value only from its one-time login state.
ALTER TABLE oidc_login_states ADD COLUMN IF NOT EXISTS remember_hours integer NOT NULL DEFAULT 0
  CHECK (remember_hours IN (0,12,24,48,72));
INSERT INTO schema_migrations(version,checksum) VALUES ('057_remembered_devices','remembered_devices_v1')
  ON CONFLICT DO NOTHING;
