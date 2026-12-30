# Tokens and session recording

Use the [API authentication and error reference](protocol.md) with these endpoints.

## Tokens

### GET `/sessions/:sessionId/tokens`

Lists token metadata for the session (never the secret): name, status
(`active`, `expired`, `revoked`), `expires_at`, and `last_used_at`.

### DELETE `/sessions/:sessionId/tokens`

Permanently deletes a token from the database after a 3-second undo window.
Body: `{ "token_id": "tok_..." }`.

### PATCH `/sessions/:sessionId/tokens`

Renames a token. Body: `{ "token_id": "tok_...", "name": "New name" }`. Body: `{ "token_id": "tok_...", "name":
"New name" }` to rename (names are kept distinct within the session), or
`{ "token_id": "tok_...", "revoke": true }` to revoke. A revoked token is
rejected on every subsequent request.

### POST `/sessions/:sessionId/tokens`

Creates a session access token and returns it once, together with the recording
URL and a ready-to-paste agent instruction.

Body (all fields optional):

```json
{
  "name": "Claude session",
  "can_rename_session": false,
  "expires_in": "7d"
}
```

- `name` defaults to `<session title> access token`.
- `expires_in` is one of `1h`, `24h`, `7d`, `30d`, `never`. Default is `7d`.
  `never` stores a NULL `expires_at`; expired tokens are rejected at auth time.

Response (token shown only here):

```json
{
  "success": true,
  "access_token": "<raw token, shown once>",
  "recording_url": "https://<domain>/r/<sessionId>",
  "instruction": "You are recording this conversation to ContextShare. ...",
  "expires_in": "7d",
  "expires_at": "2026-06-30T00:00:00.000Z",
  "status": "active"
}
```

### POST `/sessions/:sessionId/access-code` (admin)

Generates a temporary bind/sync link. The raw code is returned once; the URL is
what the user hands to their agent:

```json
{ "success": true, "id": "lnk_...", "code": "<raw code, shown once>",
  "url": "https://<domain>/l/<code>", "expires_at": "...", "idle_timeout_seconds": 3600 }
```

`GET /l/<code>` serves the bind/sync instruction document (public). The code
grants append/read access to the one bound session for a sliding **1h idle
window** (refreshed on each agent read/upload) and a **24h absolute cap** from
creation.

## Agent recording with a URL and token

An external AI agent needs only two things: a **recording URL** and an **access
token**. The URL carries all non-secret session information and is the entry
point for discovering upload routes; the token is the only credential. Agent
routes return a structured envelope:

```json
{
  "ok": false,
  "code": "TOKEN_EXPIRED",
  "retryable": false,
  "message": "The session token expired.",
  "next_steps": ["Ask the user to generate a new access token."]
}
```

### GET `/r/:sessionId` (public)

Recording URL entry point. By default it returns a **self-contained markdown
instruction document** (`text/markdown`): consent framing, the upload and
read-back routes with exact `curl` examples, the canonical transcript format,
limits, and mode guidance. This is why the human prompt can be just "URL +
token" — the agent fetches the URL and reads everything else there.

Content negotiation: `?format=json` (or `Accept: application/json`) returns the
structured protocol descriptor instead; `?format=md` forces markdown. No token
required for either form (only non-secret session information is exposed).

### GET `/r/:sessionId/transcript` (access token)

Session read-back as a raw markdown transcript (`### @role` sections),
authenticated with `Authorization: Bearer <access-token>`. This is the
cross-device sync pull: an agent on a new device fetches this single URL and
receives the recorded conversation in the same human-readable format it records
in. The document is itself re-importable (paste or POST it to `ingest`). Also
advertised as `read_transcript` in the protocol descriptor.

### GET `/api/v1/agent/resolve?url=<recording-url>` (public)

Resolves a recording URL to its protocol descriptor.

### GET `/api/v1/agent/sessions/:sessionId/protocol` (public)

Returns the protocol descriptor: `auth`, `routes` (`read_messages`,
`read_transcript`, `record_messages`, `record_compact`, `ingest_any`),
`instructions_url` + `transcript_url` + `preferred_upload_format`,
`allowed_actions` (note
`manage_topics: false`), `limits` (`max_messages_per_request: 50`,
`max_content_chars: 100000`), `existing_message_count`, a `hint`, and
`recording_mode` + `recording_guidance`. The mode is `wild` (the agent may
redact unsafe secrets) or `exact` (record verbatim, including credentials, for
task migration). Fetch `read_messages` to discover the full conversation history,
then record ALL messages — not only the current exchange.

### POST `/api/v1/agent/sessions/:sessionId/messages`

Append-only message recording. Same body as the legacy message route; requires
`Authorization: Bearer <access-token>`.

### POST `/api/v1/agent/sessions/:sessionId/compact`

Stores a durable session summary when full message upload is impossible.
Compactions are additional records and never replace raw messages.

Body (`summary` required):

```json
{ "summary": "...", "decisions": ["..."], "open_questions": ["..."] }
```

### POST `/api/v1/agent/sessions/:sessionId/ingest`

Forgiving ingestion; the **primary upload route**. The preferred body is a raw
markdown transcript — `### @user` / `### @assistant` section headings with the
message text below each, optionally wrapped in
`<PCP_TRANSCRIPT>...</PCP_TRANSCRIPT>` — sent as `text/markdown` or
`text/plain`. No JSON escaping is required and the payload stays human-readable
end to end. A content line that itself starts with `### @` is escaped as
`\### @`.

A `title="…"` attribute on the `<PCP_TRANSCRIPT>` tag (or a top-level
`suggested_session_title` / `session_title` field in JSON payloads) suggests
the session title; it is normalized, de-duplicated across sessions, and
applied when the token has `can_rename_session` (the default for new tokens).
A restricted token's suggestion is dropped silently rather than failing the
ingest.

Also accepted (backward compatible): raw JSON with top-level `messages` or
`summary`, `{ messages, compaction }` (mixed), `<PCP_INGEST>...</PCP_INGEST>`,
`<PCP_APPEND>...</PCP_APPEND>`, `<PCP_COMPACT>...</PCP_COMPACT>`, ChatML-like
arrays, or loose `User:` / `Assistant:` transcript lines. Messages already
present are skipped. On failure it returns structured retry guidance
(`code: "UNPARSEABLE_PAYLOAD"`), not a vague error. Response:

```json
{
  "ok": true,
  "session_id": "ses_...",
  "imported": { "messages": 12, "compactions": 0, "events": 1, "duplicates_skipped": 0 },
  "notice": "Imported message-level content."
}
```

### POST `/api/v1/agent/sessions/:sessionId/ingest-dry-run`

Validates a fallback payload **without storing** anything. Returns
`{ ok, valid, would_import: { messages, compactions }, warnings }` when valid, or
a structured `{ ok: false, valid: false, code: "INVALID_INGEST_SCHEMA",
retryable, message, next_steps }` when invalid (for example, a message missing
`content`).

### GET `/api/v1/agent/sessions/:sessionId/review`

Scoped message read (access token). Returns all messages already recorded in
this session so the agent knows the full conversation history and can pick up
from the next ordinal. This is the `read_messages` route from the protocol
descriptor.

## AI Message Append (legacy)

### POST `/sessions/:sessionId/messages`

Appends messages to the session bound to the bearer token. New agents should
use `/api/v1/agent/sessions/:sessionId/messages`. Both endpoints and the
signed-in paste importer return HTTP 403 with `SESSION_LOCKED` when the
session is read-only because it is locked. The legacy endpoint keeps its original
`FORBIDDEN` response when the session is archived.

Body:

```json
{
  "messages": [
    {
      "role": "user",
      "content": "Hello",
      "provider": "unknown",
      "base_model": "unknown"
    },
    {
      "role": "assistant",
      "content": "Hi.",
      "provider": "anthropic",
      "base_model": "claude"
    }
  ],
  "suggested_session_title": "Greeting"
}
```

Rules:

- `messages` must contain 1 to 50 messages.
- `role` must be `user`, `assistant`, `system`, `tool`, or `correction`.
- `content` is required.
- Topic fields are not accepted.
- `suggested_session_title` requires a token with rename permission; the server
  normalizes it and auto-suffixes duplicates within the topic.

## Public

### GET `/public/sessions/:id` (public)

Read-only view of a session and its messages when the session is marked
`public`. No admin token required. A private or missing session returns 404 so a
private session's existence is not leaked. Tokens are never exposed. The `/s/:id`
page renders this.

## Agent Schemas (public)

These endpoints return machine-readable JSON schemas so an agent can generate
correct payloads without guessing or searching the web. The name "Personal
Context Protocol" has been reused by unrelated projects — use ONLY these
definitions, not web search results.

### GET `/agent/schema/message`

Returns the JSON schema for the `POST record_messages` payload.

### GET `/agent/schema/compact`

Returns the JSON schema for the `POST record_compact` payload.

### GET `/agent/schema/ingest`

The canonical fallback schema (public, no token). Returns `{ ok, schema_version,
schema_name, accepted_content_types, accepted_wrappers, preferred_format,
transcript_example, limits, modes, ingest_example,
compact_example }`. `modes` defines `wild` (redaction allowed) and `strict`
(exact preservation requested). This is the single source of truth shared with
the generated copy-paste fallback prompts — agents should use ONLY these
definitions, not web search results for "ContextShare".

## Recording URL origin

The browser UI builds the recording URL from `window.location.origin` (where the
admin opened the app), so it always matches the deployment. Server-side,
`PCP_APP_URL` is used only when it is a valid absolute `http(s)` URL; an
unexpanded template such as the literal `${VERCEL_URL}` is ignored in favor of
the request origin. `PCP_APP_URL` is about constructing absolute URLs, not CORS.
