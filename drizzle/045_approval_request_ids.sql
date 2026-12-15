-- An open tab or an unused preview may outlive a permanently deleted session.
-- Reserve request IDs without retaining the UUID, owner or question contents.
CREATE TABLE IF NOT EXISTS approval_request_ids (
  id_hash bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32)
);

CREATE OR REPLACE FUNCTION pcp_reserve_approval_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO approval_request_ids(id_hash) VALUES (sha256(uuid_send(NEW.id)))
    ON CONFLICT DO NOTHING;
  -- The waiter reads the existing row and verifies its binding and payload on
  -- retries. If the original was deleted, there is no row to authorize.
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER pcp_reserve_approval
  BEFORE INSERT ON approval_questions
  FOR EACH ROW EXECUTE FUNCTION pcp_reserve_approval_id();

INSERT INTO approval_request_ids(id_hash)
  SELECT sha256(uuid_send(id)) FROM approval_questions ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations(version,checksum) VALUES('045_approval_request_ids','approval_request_ids_v1') ON CONFLICT DO NOTHING;
