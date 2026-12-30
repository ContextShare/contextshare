-- A browser adapter receives one narrow append capability. Tokens are
-- replaceable without changing the owner’s existing conversation links.
CREATE TABLE IF NOT EXISTS chatgpt_import_tokens (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS chatgpt_tokens_owner ON chatgpt_import_tokens(owner_id,created_at DESC);

-- Only sessions created in the import transaction are eligible. An external
-- key, task title or user-supplied session ID cannot register a destination.
CREATE TABLE IF NOT EXISTS chatgpt_conversations (
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  session_id text NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id,conversation_id)
);

-- Keep the original digest and ordinal through edits, deletion and compaction.
-- A retry must never restore removed content or overwrite the owner’s edits.
CREATE TABLE IF NOT EXISTS chatgpt_import_receipts (
  session_id text NOT NULL REFERENCES chatgpt_conversations(session_id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  UNIQUE (session_id,ordinal),
  PRIMARY KEY (session_id,message_id)
);

INSERT INTO schema_migrations(version,checksum) VALUES ('068_chatgpt_import','chatgpt_import_v1')
  ON CONFLICT DO NOTHING;
