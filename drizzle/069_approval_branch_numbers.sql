-- Allocate a distinct sibling number even across independent waiter sessions.
-- No owner, question, source ID or decision survives here after deletion.
CREATE TABLE IF NOT EXISTS approval_branch_numbers (
  branch_key bytea PRIMARY KEY CHECK (octet_length(branch_key) = 32),
  last_number bigint NOT NULL CHECK (last_number > 0)
);

INSERT INTO schema_migrations(version,checksum) VALUES('069_approval_branch_numbers','approval_branch_numbers_v1')
  ON CONFLICT DO NOTHING;
