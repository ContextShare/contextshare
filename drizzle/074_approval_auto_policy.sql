-- No account opts in as a consequence of upgrading. A missing row means
-- manual review. Decisions retain the policy revision at the time of choice.
CREATE TABLE IF NOT EXISTS approval_auto_policies (
  owner_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  threshold numeric(4,3) NOT NULL DEFAULT 0.5 CHECK (threshold > 0 AND threshold <= 1),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO schema_migrations(version,checksum) VALUES ('074_approval_auto_policy','approval_auto_policy_v1')
  ON CONFLICT DO NOTHING;
