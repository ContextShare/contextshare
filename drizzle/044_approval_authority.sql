-- Re-enabling a device or returning a task must not revive an older answer.
CREATE INDEX IF NOT EXISTS approval_task_idx ON approval_questions(task_id);
CREATE INDEX IF NOT EXISTS approval_instance_idx ON approval_questions(instance_id);

CREATE OR REPLACE FUNCTION pcp_cancel_approval_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE approval_questions SET state='cancelled', updated_at=clock_timestamp(),
    history=history || jsonb_build_array(jsonb_build_object('action','cancelled','actor','system',
      'text',TG_ARGV[0],'at',clock_timestamp(),'revision',revision))
  WHERE state IN ('open','clarification','answered','claimed')
    AND ((TG_TABLE_NAME='tasks' AND task_id=OLD.id)
      OR (TG_TABLE_NAME='plugin_instances' AND instance_id=OLD.id));
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER pcp_cancel_approval_task
  AFTER UPDATE OF owner_user_id ON tasks
  FOR EACH ROW WHEN (OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id)
  EXECUTE FUNCTION pcp_cancel_approval_authority('Task owner changed');

CREATE OR REPLACE TRIGGER pcp_cancel_approval_device
  AFTER UPDATE OF revoked, desired_config, owner_user_id, device_id, purpose, scope_session_id, client_type ON plugin_instances
  FOR EACH ROW WHEN (
    (OLD.owner_user_id,OLD.device_id,OLD.purpose,OLD.scope_session_id,OLD.client_type)
      IS DISTINCT FROM (NEW.owner_user_id,NEW.device_id,NEW.purpose,NEW.scope_session_id,NEW.client_type)
    OR NEW.revoked OR (NEW.desired_config->>'sync_enabled') IS DISTINCT FROM 'true')
  EXECUTE FUNCTION pcp_cancel_approval_authority('Device authorization changed');

CREATE OR REPLACE TRIGGER pcp_cancel_approval_thread
  AFTER UPDATE OF device_id, agent_name, external_key ON sessions
  FOR EACH ROW WHEN ((OLD.device_id,OLD.agent_name,OLD.external_key)
    IS DISTINCT FROM (NEW.device_id,NEW.agent_name,NEW.external_key))
  EXECUTE FUNCTION pcp_fence_approvals();

INSERT INTO schema_migrations(version,checksum) VALUES('044_approval_authority','approval_authority_v1') ON CONFLICT DO NOTHING;
