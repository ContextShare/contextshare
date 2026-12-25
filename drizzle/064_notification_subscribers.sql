-- An empty selection opts a new user into nothing. Keep the effective event
-- array on each destination so workers can recheck it in the delivery query.
CREATE TABLE IF NOT EXISTS notification_defaults (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  subscriptions text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS notification_smtp_server (
  id integer PRIMARY KEY CHECK (id=1),
  encrypted_config text
);
INSERT INTO notification_smtp_server(id) VALUES(1) ON CONFLICT DO NOTHING;

ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS follow_defaults boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_target text;

-- Keep cancelled work visible, including a retry that will never run.
-- A worker increments attempts on claim, so an in-flight or completed
-- delivery has no matching retry at its current attempt number. Its worker
-- records the actual result instead. Removing the account erases its logs.
CREATE OR REPLACE FUNCTION pcp_log_notification_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.attempts=0 OR EXISTS (
    SELECT FROM notification_history WHERE user_id=OLD.user_id AND event_id=OLD.event_id
      AND device_id=OLD.device_id AND attempt=OLD.attempts AND status='retrying'
  ) THEN
    INSERT INTO notification_history
      (user_id,kind,object_id,status,title,body,detail,attempt,device_id,device_nickname,event_id,event_at,provider)
    SELECT id,OLD.kind,OLD.object_id,'skipped','','','Delivery settings changed.',OLD.attempts+1,
      OLD.device_id,OLD.device_nickname,OLD.event_id,OLD.created_at,
      CASE WHEN OLD.device_id='smtp' OR OLD.device_id LIKE 'smtp-%' THEN 'smtp' ELSE 'bark' END
    FROM users WHERE id=OLD.user_id FOR KEY SHARE;
  END IF;
  RETURN OLD;
END $$;
CREATE OR REPLACE TRIGGER pcp_notification_cancelled AFTER DELETE ON notification_deliveries
  FOR EACH ROW EXECUTE FUNCTION pcp_log_notification_cancellation();

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE version='064_notification_subscribers') THEN
    -- A previous inbox selection is the closest user-wide default. External
    -- destinations retain their exact custom choices, even if different.
    INSERT INTO notification_defaults(user_id,subscriptions)
      SELECT user_id,subscriptions FROM notification_settings WHERE provider='web'
      ON CONFLICT DO NOTHING;
    UPDATE notification_settings SET follow_defaults=true WHERE provider='web';

    -- Retain the old account mailbox and proof. The old encrypted connection
    -- is ONLY the binding for that proof and never becomes a site sender.
    UPDATE notification_settings n SET email_target=u.email,
      enabled=n.enabled AND u.email IS NOT NULL,
      challenge_hash=NULL,challenge_expires=NULL,challenge_attempts=0,last_test_at=NULL
    FROM users u WHERE n.user_id=u.id AND n.provider='smtp';
    -- Do not replay queued personal mail through a different sender.
    DELETE FROM notification_deliveries WHERE device_id='smtp';
  END IF;
END $$;

ALTER TABLE notification_settings DROP CONSTRAINT IF EXISTS notification_settings_provider;
ALTER TABLE notification_settings ADD CONSTRAINT notification_settings_provider CHECK (
  (provider='bark' AND bark_key IS NOT NULL AND smtp_connection IS NULL AND email_target IS NULL)
  OR (provider='web' AND id='web' AND bark_key IS NULL AND smtp_connection IS NULL AND email_target IS NULL)
  OR (provider='smtp' AND (id='smtp' OR id LIKE 'smtp-%') AND bark_key IS NULL
      AND (id='smtp' OR (smtp_connection IS NULL AND email_target IS NOT NULL))
      AND (NOT enabled OR (verified_for IS NOT NULL AND email_target IS NOT NULL)))
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_email_target_idx
  ON notification_settings (user_id,lower(email_target)) WHERE provider='smtp';

-- Clear outstanding challenges on a profile change, including requests
-- whose SMTP transport has not returned yet.
CREATE OR REPLACE FUNCTION pcp_reset_notification_email() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE notification_settings SET enabled=false,verified_for=NULL,last_test_at=NULL,
    challenge_hash=NULL,challenge_expires=NULL,challenge_attempts=0
    WHERE user_id=NEW.id AND provider='smtp';
  DELETE FROM notification_deliveries d USING notification_settings n
    WHERE d.user_id=NEW.id AND n.user_id=d.user_id AND n.id=d.device_id AND n.provider='smtp';
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION pcp_queue_notification(event_kind text, target_id text, changed_fields text[] DEFAULT '{}')
RETURNS void LANGUAGE plpgsql AS $$
DECLARE recipient text; event_number bigint; version_number integer;
BEGIN
  CASE
    WHEN event_kind IN ('task.created','task.renamed','task.moved','task.updated') THEN
      SELECT owner_user_id INTO recipient FROM tasks WHERE id=target_id;
    WHEN event_kind IN ('session.created','session.connection_lost','session.completed') THEN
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
      WHERE user_id=recipient AND enabled AND event_kind=ANY(subscriptions)
        AND (provider<>'smtp' OR EXISTS (
          SELECT FROM notification_smtp_server WHERE id=1 AND encrypted_config IS NOT NULL FOR SHARE))
      FOR SHARE
  ), posted AS (
    INSERT INTO notification_inbox(user_id,event_id,kind,object_id)
      SELECT recipient,event_number,event_kind,target_id FROM opted WHERE provider='web'
  )
  INSERT INTO notification_deliveries(user_id,device_id,device_nickname,event_id,kind,object_id,fields,object_revision)
    SELECT recipient,id,nickname,event_number,event_kind,target_id,changed_fields,version_number
    FROM opted WHERE provider IN ('smtp','bark');
END $$;

-- Resolve the final owner and visibility at commit. A rolled back, archived,
-- group or transient session does not create a notification.
CREATE OR REPLACE FUNCTION pcp_notify_session_create() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pcp_queue_notification('session.created', NEW.id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pcp_session_creation_notification ON sessions;
CREATE CONSTRAINT TRIGGER pcp_session_creation_notification AFTER INSERT ON sessions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pcp_notify_session_create();

INSERT INTO schema_migrations(version,checksum)
  VALUES ('064_notification_subscribers','notification_subscribers_v1') ON CONFLICT DO NOTHING;
