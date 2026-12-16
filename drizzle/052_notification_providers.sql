-- Keep existing Bark IDs, subscriptions, encrypted keys, queued work and
-- delivery history intact. No channel is created from an account address.
ALTER TABLE notification_settings
  ALTER COLUMN bark_key DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'bark',
  ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS smtp_connection text,
  ADD COLUMN IF NOT EXISTS verified_for text,
  ADD COLUMN IF NOT EXISTS challenge_hash text,
  ADD COLUMN IF NOT EXISTS challenge_expires timestamptz,
  ADD COLUMN IF NOT EXISTS challenge_attempts integer NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='notification_settings'::regclass
    AND conname='notification_settings_provider') THEN
    ALTER TABLE notification_settings ADD CONSTRAINT notification_settings_provider CHECK (
      (provider='bark' AND bark_key IS NOT NULL AND smtp_connection IS NULL)
      OR (provider='web' AND id='web' AND bark_key IS NULL AND smtp_connection IS NULL)
      OR (provider='smtp' AND id='smtp' AND bark_key IS NULL AND smtp_connection IS NOT NULL
          AND (NOT enabled OR verified_for IS NOT NULL))
    );
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS notification_smtp_rate (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_test_at timestamptz NOT NULL
);
-- Remember the highest started release separately from app_instance.
-- Unflagged build/preflight scripts also write app_instance.version.
CREATE TABLE IF NOT EXISTS notification_runtime (
  id text PRIMARY KEY CHECK (id='instance_1'),
  version text NOT NULL
);
INSERT INTO notification_runtime(id,version)
  SELECT id,version FROM app_instance WHERE id='instance_1' AND initialized_at IS NOT NULL
  ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS notification_inbox (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id bigint NOT NULL DEFAULT nextval('notification_event_id_seq'),
  kind text NOT NULL,
  object_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  PRIMARY KEY(user_id,event_id)
);
CREATE INDEX IF NOT EXISTS notification_unread ON notification_inbox(user_id,event_id) WHERE read_at IS NULL;
ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS object_revision integer;
ALTER TABLE notification_history ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'bark';

-- A profile change cannot forward queued alerts or resurrect a prior
-- verification if the previous address is later restored.
CREATE OR REPLACE FUNCTION pcp_reset_notification_email() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE notification_settings SET enabled=false,verified_for=NULL,
    challenge_hash=NULL,challenge_expires=NULL,challenge_attempts=0
    WHERE user_id=NEW.id AND provider='smtp';
  DELETE FROM notification_deliveries d USING notification_settings n
    WHERE d.user_id=NEW.id AND n.user_id=d.user_id AND n.id=d.device_id AND n.provider='smtp';
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_notification_address_change
  AFTER UPDATE OF email ON users FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION pcp_reset_notification_email();

-- Notification ownership is narrower than board visibility. Resolve the
-- source and all opted-in destinations inside its originating transaction.
CREATE OR REPLACE FUNCTION pcp_queue_notification(event_kind text, target_id text, changed_fields text[] DEFAULT '{}')
RETURNS void LANGUAGE plpgsql AS $$
DECLARE recipient text; event_number bigint; version_number integer;
BEGIN
  CASE
    WHEN event_kind IN ('task.created','task.renamed','task.moved','task.updated') THEN
      SELECT owner_user_id INTO recipient FROM tasks WHERE id=target_id;
    WHEN event_kind IN ('session.connection_lost','session.completed') THEN
      SELECT owner_user_id INTO recipient FROM sessions
        WHERE id=target_id AND class<>'group' AND NOT archived;
    WHEN event_kind='approval.requested' THEN
      SELECT owner_id,revision INTO recipient,version_number FROM approval_questions
        WHERE id=target_id::uuid AND state='open' AND decision IS NULL;
    WHEN event_kind='plugin.outdated' THEN
      SELECT owner_user_id INTO recipient FROM plugin_instances WHERE id=target_id AND NOT revoked;
    ELSE RETURN;
  END CASE;
  IF recipient IS NULL THEN RETURN; END IF;
  event_number := nextval('notification_event_id_seq');
  WITH opted AS MATERIALIZED (
    SELECT id,nickname,provider FROM notification_settings
      WHERE user_id=recipient AND enabled AND event_kind=ANY(subscriptions) FOR SHARE
  ), posted AS (
    INSERT INTO notification_inbox(user_id,event_id,kind,object_id)
      SELECT recipient,event_number,event_kind,target_id FROM opted WHERE provider='web'
  )
  INSERT INTO notification_deliveries(user_id,device_id,device_nickname,event_id,kind,object_id,fields,object_revision)
    SELECT recipient,id,nickname,event_number,event_kind,target_id,changed_fields,version_number
    FROM opted WHERE provider IN ('smtp','bark');
END $$;

INSERT INTO schema_migrations(version,checksum) VALUES('052_notification_providers','notification_providers_v1')
  ON CONFLICT DO NOTHING;
