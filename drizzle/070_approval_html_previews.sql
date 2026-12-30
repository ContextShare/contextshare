-- The question fixes the private owner, task, session and project. There is
-- no path or user-supplied storage namespace. A page is inserted exactly
-- once with its prompt and removed with the private approval record.
CREATE TABLE IF NOT EXISTS approval_html_previews (
  approval_id uuid NOT NULL REFERENCES approval_questions(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 32),
  option_id text NOT NULL CHECK (option_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  asset_id uuid NOT NULL UNIQUE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  html text NOT NULL CHECK (octet_length(html) BETWEEN 1 AND 16384),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (approval_id, revision, option_id),
  CHECK (sha256 = encode(sha256(convert_to(html, 'UTF8')), 'hex'))
);

INSERT INTO schema_migrations(version,checksum) VALUES('070_approval_html_previews','approval_html_previews_v1')
  ON CONFLICT DO NOTHING;
