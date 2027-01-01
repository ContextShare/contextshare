# Session management and administration

Use the [API authentication and error reference](protocol.md) with these endpoints.

## Scoped Manager

The scoped manager API is intended for trusted sync workers using a scoped
token. A global token with `read_all`, `create_sessions`, and `mint_tokens` can
create and retrieve sessions without using the UI credential.

### POST `/manager/sessions`

Creates a session, or returns the existing session when `external_key` already
exists. This makes retries from a session synchronizer idempotent. Existing
clients may omit `external_key` and retain the original create-only behavior.

Body additions:

```json
{
  "title": "Codex task",
  "mode": "exact",
  "external_key": "win-384de1b4:codex:0199abcd"
}
```

`external_key` is the caller's own stable identity for the source transcript,
conventionally `<device-id>:<source-kind>:<native-session-id>`. It is treated as
opaque, must be 1–200 characters, and must not contain control characters; an
invalid value returns `VALIDATION_ERROR`.

The response includes `created`, `session_id`, `recording_url`, and an
`access_token` when the scoped token has `mint_tokens`. `created` is `false`
when an existing session was returned, which is what makes a retried push
idempotent.

### GET `/manager/sessions/by-key/:key`

Resolves an external session key and returns its current append cursor, so a
sync worker can resume an upload instead of re-sending messages PCP already
holds:

```json
{
  "found": true,
  "external_key": "win-384de1b4:codex:0199abcd",
  "session_id": "ses_…",
  "title": "Codex task",
  "mode": "exact",
  "message_count": 12,
  "last_ordinal": 12,
  "sync": {
    "state": "synced",
    "cursor": 12,
    "confirmed_at": "2026-12-03T18:00:00.000Z",
    "attempted_at": "2026-12-03T18:00:00.000Z",
    "last_error": null
  }
}
```

A key that falls outside the token's folder or session scope returns `found:
false` rather than `403`, so the boundary cannot be used to probe for sessions
the token may not read. As with every agent-facing route, no topic id is
returned.

### POST `/manager/sessions/by-key/:key/sync-receipt`

Records metadata for a server-confirmed sync attempt. This route never accepts
transcript content or credentials. It requires `create_sessions` and the same
folder/session scope as the external key. The body is:

```json
{
  "provider": "opencode",
  "device_id": "linux-1",
  "source_fingerprint": "123:456",
  "source_updated_at": "2026-12-03T18:00:00.000Z",
  "cursor": 12,
  "state": "synced",
  "last_error": null,
  "deployment_version": "0.4.12"
}
```

`state` is one of `synced`, `queued`, `failed`, `conflict`, or `never`.
`GET /manager/sessions/by-key/:key` returns the latest receipt under `sync`.
The receipt is separate from the live presence lease: a running provider can
be queued or failed, and an idle provider can remain synced.

### GET `/manager/tree`

Returns the scoped folder/session tree.

### POST `/manager/search`

Searches message content within the scoped token boundary. The body accepts
`query`, optional `limit`, and optional `session_id`.

### POST `/manager/sessions/:id/tokens`

Mints a session recording token for an existing session when the scoped token
has `mint_tokens` and covers the target session.

### GET|POST|DELETE `/manager/sessions/:id/links`

Reads or changes labelled relationships between sessions. Links are useful for
representing rewrite branches and source-to-import relationships without
changing the append-only message history.

Body:

```json
{
  "title": "Research",
  "description": "optional"
}
```

### POST `/topics/:id/rename`

Renames a topic.

Body:

```json
{
  "title": "new-title"
}
```

### POST `/topics/:id/archive`

Archives or restores a topic. Body (optional): `{ "archived": false }` to
restore from trash. When omitted, the topic is archived (`archived: true`).

### DELETE `/topics/:id`

Permanently deletes a topic from trash. Sessions under it move to Uncategorized.

### DELETE `/sessions/:id`

Permanently deletes a session and all its child data (messages, tokens,
compactions, events).

### POST `/trash/empty`

Permanently deletes ALL archived sessions and topics. Returns
`{ sessions_deleted, topics_deleted }`.

## Admin Sessions

[Endpoint details and examples](web-ui-resources.md#admin-sessions).

- GET `/sessions`
- POST `/sessions`
- GET `/topics/:topicId/sessions`
- POST `/topics/:topicId/sessions`
- GET `/sessions/:id`
- PATCH `/sessions/:id`
- POST `/sessions/:id/move` (admin)
- POST `/sessions/:id/import`
- GET `/sessions/:id/review`
- PATCH `/sessions/:id/messages/:messageId`
- POST `/sessions/:id/messages/delete`
- GET `/sessions/:id/events`
- GET `/sessions/:id/compactions`
- POST `/sessions/:id/archive`
