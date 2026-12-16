# API Reference

Base path: `/api/v1`

## Components and session timing

`GET /api/v1/components` returns `{editable, components}` for a signed-in
browser. Each row carries `id`, `available`, `preferred` and `enabled`. The
effective switch requires both availability and preference. A personal
session can `PATCH /api/v1/components` with its CSRF header and a single
`{id, enabled}` change. Turning off Approvals sends open questions back for
local review. Previously submitted decisions still need acknowledgment.

`GET /api/v1/sessions/:id/stats` requires a browser identity with access to
the session. It returns `{events, next}` in stable event-key order with up to
200 entries. Repeat using `?after=<next>` until `next` is null. A disabled
view returns `{events: [], next: null, disabled: true}`. Fetch the ordinary
session review to join by `message_id`. Read [Stats](components/stats.md) for
timing and token semantics.

On the first page only, `decision_waits` can contain closed
`{start_ms, end_ms}` spans for the signed-in owner. It is omitted for
ineligible readers, disabled Approvals and empty results. The board's
opening or revision timestamp starts each interval. Clarification, an
individual or bulk decision, local handoff, cancellation or expiry closes
it. A revised question begins a separate interval. Device response and
acknowledgment time are excluded. Overlapping intervals can occur.

`POST /api/v1/plugin/session-stats` requires the enrolled upload instance,
a live writer and a verified sync receipt for that same snapshot and run.
See the [optional upload contract](plugin-protocol.md#session-measurements).

A successful sync verification advertising both `stats_version: 1` and
`stats_timing_version: 1` supports the optional event field `action`.
Omit it for older servers. Valid pairs for `kind: "tool"` are
`agent/agent_wait`, `write_stdin/command_poll`, `approval/user_wait` and
`other/sleep`. Report `sleep` only for a completed `clock.sleep` call with
both recorded timestamps. For `kind: "model"` the allowed actions are
`model_wait`, `turn_ttft` (turn start to first token), `api_retry`,
`streaming`, `queue`, `compaction` and `idle`. They require explicit timing
and no usage counters. Include both timestamps or one timestamp with
`duration_ms`. A completed compaction may have just `end_ms` as a marker.
Never infer a model action from a gap in the transcript.

`POST /api/v1/rules/preview` checks browser authorization, CSRF and the
Conditional Rules switch. It accepts `paths` (null or a subset of the four
example paths displayed on `/rules`) and `maxBytes` (integer 0–512). The
response explains matches, skips, conflicts and required instructions. A
blocked preview returns no combined text. No user rules or files are read.

## Personal profile

`GET /profile` requires web UI authentication. It returns `account_url` for
Casdoor settings and `stats` with `sessions` and `archived`. Total sessions
include archived ones. Counts are personal even for admins and exclude
group sessions. Personal counts remain available with Stats disabled.
Break-glass login returns two nulls.

## Personal Stats

`GET /api/v1/stats?days=30` requires a signed-in personal browser session.
The only query parameter is one of `days=7`, `days=30` (default) or
`days=90`. Invalid or repeated parameters return 400. Responses are
private and non-cacheable. Disabled Stats returns `{disabled: true}`.

The response is `{days, limit, has_more, sessions, actions}`. It covers the
40 most recently active non-archived sessions owned by the reader, excluding
group sessions. Linked identities and administrator privileges do not
expand this set. The later of creation and last message determines activity.
The window selects sessions. All valid measurements for each selected
session contribute, including earlier events.

Each session includes `id`, `title`, `last_active`, `elapsed_ms`, `timed_ms`,
`unmeasured_ms`, `wait_ms`, `tools`, `failures`, `retries` and `usage`.
The usage counters are `input`, `output`, `cached`, `reasoning` and `total`.
Cached and reasoning tokens are subsets. Total is reported or computed
from a complete input/output pair per event. Missing measurements are
`null`. Explicit zeroes remain zero. Tool calls and API retries are counted
only when the corresponding events exist. An adapter can omit retry
telemetry while providing tool events. Failures count failed tool and
model operations, or return `null` if neither kind was recorded.

Elapsed time spans recorded timestamps. Parent turns bound the timeline
but do not contribute timed actions. Within a session, overlapping measured
actions count once toward timed time, and overlapping waits count once
toward wait time. Unmeasured time is the remaining elapsed time. Eligible
Approval intervals contribute only their timing. The `actions` array
contains `{lane, count, timed, duration_ms}` for each observed activity.
`timed` counts events with a placed interval. Each lane's duration sums its
per-session interval unions. Concurrent lanes can overlap, so their totals
cannot be added to obtain elapsed time.

## Authentication

See [account resume](protocol-connections.md#account-resume) for child launches
and the owner-only session resume preview.

Agent and manager endpoints use:

```http
Authorization: Bearer <token>
```

Human (web UI) endpoints — everything under "Admin" / "Sessions" / "Topics"
below — authenticate with the Casdoor OIDC browser session instead (see
[Human sign-in](#human-sign-in-oidc)). Since v0.2.0 the legacy single admin
token is accepted as a Bearer header on those routes **only** when the
deployment sets `PCP_BREAK_GLASS_ADMIN_LOGIN=1`; otherwise it is rejected with
`401 BREAK_GLASS_DISABLED`. Per-session recording tokens and scoped manager
tokens are unchanged and never accepted on web UI routes.

Web UI authorization:

- Members of the admin group (`PCP_OIDC_ADMIN_GROUP`) and the break-glass
  admin see and manage every session.
- Other signed-in members see only sessions they own or whose `principal` is
  linked to them. Unowned sessions and `class: "group"` sessions are
  admin-only. Another user's session returns `403 FORBIDDEN`.
- Members use the board, search, projects, categories, message correction, tokens,
  export, events and diagnostics within their workspace. Instance-wide credentials,
  recovery token rotation and identity grants require administrative authority.
- Cookie-authenticated `POST`/`PATCH`/`DELETE` requests must send the CSRF
  token from the `__Host-pcp_csrf` cookie in the `X-PCP-CSRF` header, or get
  `403 CSRF_REJECTED`.

## Open a recorded Codex thread

`GET /tasks/:id` includes `can_copy_resume` and nullable `codex_thread_id` per visible session.
The loopback `GET /detect` adds `device_id` to `agent` and `instance_id` for [desktop routing](readme.md#reopen-an-existing-codex-thread).
Opening a link issues no ticket or transcript grant.

## Start a local session

Board and task responses include `can_launch` for open tasks owned by the
signed-in user without a direct, unarchived agent. A child task does not
occupy its parent's slot. A disconnected agent is still assigned.

1. `POST /tasks/:id/launch` with `{"instance_id":"pin_..."}` requires a human
   browser session and CSRF header. Returns a single-use `ticket` valid for
   60 seconds on that owner's paired, sync-enabled upload device. Only its
   SHA-256 digest is stored. Never put this value in URLs or logs.
2. The browser sends only the ticket to the loopback launcher. The companion
   uses its own paired credential with `POST /plugin/task-launch` and
   `{"ticket":"..."}` for the selected `task_id`, `title` and optional
   `project_key`. This cannot read transcripts or issue context grants.
3. `POST /plugin/lifecycle` with action `start`, a fresh Codex `native_id`,
   `run_id` and `launch_ticket` rechecks assignment and consumes the ticket
   in the writer transaction. Parent, project, resume and session overrides
   are rejected. A conflict returns `409`; unauthorized or expired requests
   return `403`. The next sync uses the normal bound session, never the ticket.

## Error Shape

```json
{
  "error": "Unable to append messages: AI session recording / append message transaction - session lookup failed",
  "code": "INTERNAL_ERROR"
}
```

Every error must include consequence, module/process, and cause.

## Public And Setup

### GET `/health`

Returns service status.

### GET `/setup/status`

Ensures the database schema exists when `DATABASE_URL` is configured, then returns whether the app has been initialized. In normal Vercel and Docker deployments this is already true because deploy initialization runs during build or container start.

### POST `/setup/init`

Fallback initializer for cases where deploy initialization did not run. It ensures the database schema exists, initializes the app, and returns the UI token once. If `PCP_ADMIN_TOKEN` is configured, setup stores that token hash and returns no plaintext token. If `PCP_ADMIN_TOKEN` is not configured, setup generates a temporary first-login token, returns it once, and prints it once in server logs so zero-config deployments can still log in. If the app is initialized but the `ui_auth` credential row is missing, setup creates and returns one replacement token.

Response:

```json
{
  "success": true,
  "initialized": true,
  "ui_token": "<shown once or null when PCP_ADMIN_TOKEN is configured>",
  "env_admin_token_configured": false,
  "message": "No PCP_ADMIN_TOKEN was configured, so PCP generated a first-login admin token. It is shown once here and printed once in deployment logs. Log in with it, then change it immediately in Settings so the real credential is never visible in logs."
}
```

## Human sign-in (OIDC)

`/auth/login`, `/auth/callback` and `/auth/logout` live at the site root (not
under `/api/v1`); `/auth/config` and `/auth/me` are under `/api/v1`.

### GET `/auth/login?next=/path`

Starts the Casdoor authorization-code flow with `state`, `nonce` and PKCE
(S256), stores them server-side under a short-lived `__Host-pcp_oidc` cookie
and redirects (303) to Casdoor. `next` must be a same-origin path. When any
`PCP_OIDC_*` variable is missing, login is disabled and this redirects to
`/login?auth_error=OIDC_DISABLED` (fail closed).

### GET `/auth/callback`

The `PCP_OIDC_REDIRECT_URI` target. Consumes the login state once, checks
`state`, exchanges the code with the PKCE verifier, and verifies the ID token
(JWKS signature with asymmetric algorithms only, issuer, audience, expiry,
nonce). Users without `PCP_OIDC_REQUIRED_GROUP` in the `groups` claim are
redirected to `/login?auth_error=GROUP_REQUIRED` and no user or session is
created. On success a new session is issued (`__Host-pcp_session`: HttpOnly,
Secure, SameSite=Lax; `__Host-pcp_csrf`: readable CSRF token), any previous
session cookie is revoked, and the browser is redirected to `next`.

### POST `/auth/logout`

Revokes the server-side session (CSRF-checked) and clears the cookies.

### GET `/auth/config`

Public, secret-free: `{ "oidc_enabled", "oidc_error", "break_glass_enabled" }`
for the login page. `oidc_error` names missing variables, never values.

### GET `/auth/me`

The signed-in user: `{ "user_id", "display_name", "picture_url", "is_admin",
"method", "session_expires_at", "server_time" }`. The timestamps are ISO 8601
UTC. `session_expires_at` is the PCP browser session deadline for `oidc`,
not the provider token expiry, and is `null` for `break_glass`. Reading this
endpoint does not extend the session. `401` when anonymous.

## Identity claims

### POST `/sessions/:id/claims` (admin)

Issues a single-use claim code for the session and a platform principal.
Body `{ "principal": "telegram:100000001" }` (defaults to the session's own
principal). Group sessions return `409 GROUP_SESSION`. The plaintext code is
returned once (only its SHA-256 is stored) and expires after 15 minutes:

```json
{ "success": true, "claim_id": "clm_...", "code": "ABCDE-FGHJK-MNPQR-STVWX",
  "claim_url": "https://pcp.example.com/claim?code=...", "expires_at": "..." }
```

### POST `/claims/redeem`

Signed-in Casdoor users only (CSRF-checked). Body `{ "code": "..." }`. Links
the claim's principal to the caller (`identities`), makes the caller the
session owner, and marks the claim redeemed. Later sessions with that principal
become visible to (and, when a principal is attached, owned by) the same user.
Errors: `400 CLAIM_INVALID`, `409 CLAIM_ALREADY_REDEEMED`, `410 CLAIM_EXPIRED`,
`409 PRINCIPAL_LINKED_ELSEWHERE`, `409 SESSION_OWNED`, `429 RATE_LIMITED`
(10 failed attempts per user per 15 minutes). The `/claim` page wraps this.

### GET `/identities`

Linked principals: all for admins, the caller's own otherwise.

### DELETE `/identities` (admin)

Body `{ "principal": "telegram:..." }`. Unlinks a principal; existing session
owners are kept.

## Service sync (channel plugins)

Authenticated with `Authorization: Bearer pcps_...` service credentials only.
Full semantics in [service-sync.md](service-sync.md).

### GET|POST|DELETE `/service-credentials` (admin, web UI)

List, mint (`{ name, principal_prefixes, expires_in? }`, token shown once) or
revoke (`{ id }`) service credentials.

Credential kinds: only `channel` credentials are accepted here; `ingress` and
`broker` credentials get `401`. The `astrbot:` prefix is reserved for the
AstrBot ingress credential and is only ever asserted through the broker.

### POST|DELETE `/service/grants`

Create the turn grant for `{ session_key, principal, chat, group_id?, ttl_seconds?, issue_claim? }`
or end it (`{ session_key }`). Returns `{ grant_id, session_id, readable_session_ids, expires_at, linked, claim }`.
`403 PRINCIPAL_NOT_ALLOWED` when the credential may not assert that principal.
A linked direct-chat principal reads all of its user's non-group sessions; owner-bound
channels (OpenClaw-WeChat) rely on this plus a plugin-side pin (see
[service-sync.md](service-sync.md#owner-bound-channels-openclaw-pcp-021)).

### POST `/service/sync`

`{ session_key, external_key, messages }`: append one turn to the grant's home
session, idempotent by `external_key` (`duplicate: true` on replay). Broker
grants (`[agent:<agent>:]pcp:<grant id>` keys) are read-only for plugins: `403`.

### POST `/service/recall`

`{ session_key, session_id?, limit? }`: recent messages from the grant's
readable sessions. A session outside the grant is `403`.

### POST `/service/search`

`{ session_key, query, limit? }`: substring search within the grant's readable
sessions. Without a live grant every service read/write is `403 GRANT_REQUIRED`.

## PCP broker (AstrBot path)

Called only by the loopback broker process (`broker/server.js`), never by a
plugin directly. Semantics in [broker.md](broker.md).

### POST `/service/broker/turns`

Prepare one AstrBot turn. `Authorization: Bearer <broker credential>`,
`x-pcp-ingress-authorization: Bearer <AstrBot ingress credential>`,
`x-pcp-signature: v1=<hex HMAC-SHA256>` over the raw body
`{ stamp, message: { text } }`, all forwarded unchanged from AstrBot. Any
credential, signature, replay-window or nonce failure is `401` (`code`:
`INGRESS_CREDENTIAL_INVALID`, `BAD_SIGNATURE`, `STALE_STAMP`,
`REPLAYED_STAMP`, ...). Returns `{ turn_id, session_key, agent, model,
messages, expires_at }`: the OpenClaw request to make with
`x-openclaw-session-key: <session_key>` (`agent:<agent>:pcp:<turn_id>`; the prefix makes OpenClaw run that agent).

### POST `/service/broker/turns/complete`

`{ turn_id, status: "ok" | "error", reply?, error_code? }` with the broker
credential that prepared the turn: records the reply and ends the turn's
grant. `404 TURN_NOT_FOUND` for unknown, finished or expired turns.

## Break-glass admin token

### GET `/auth/check`

Returns `401 BREAK_GLASS_DISABLED` unless `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.
When enabled, validates a UI/admin bearer token before opening the dashboard. If `PCP_ADMIN_TOKEN` is configured, the deployment token is reconciled into `ui_auth` before validation. Missing generated credentials return `SETUP_REQUIRED`; configured-but-unusable deployment credentials return `INVALID_ADMIN_TOKEN` or `ADMIN_CREDENTIAL_NOT_INITIALIZED` with a deployment guide URL.

### PATCH `/auth/token`

Updates the UI/admin token after the caller authenticates with the current valid UI token. This endpoint is disabled while `PCP_ADMIN_TOKEN` is configured because the environment variable owns the credential.

## Admin Topics

### GET `/topics`

Lists topics with session counts.

### POST `/topics`

Creates a topic. `title` is optional and free-text: omit it (or send `{}`) and
the server generates a unique default name (`New Topic`, `New Topic 2`, ...).
Duplicate titles are auto-suffixed instead of rejected.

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

## Projects (web UI)

[Endpoint details and examples](web-ui-resources.md#projects-web-ui).

- GET `/projects`
- POST `/projects` (admin)
- GET `/projects/:id`
- PATCH `/projects/:id` (admin)
- POST `/projects/:id/workspaces` (admin)
- PATCH `/sessions/:id/context` (admin)
- GET `/conflicts?status=open|resolved|dismissed` (admin)
- PATCH `/conflicts/:id` (admin)
- POST `/conflicts/:id/merge-request` (admin)

## Tasks (sprint board)

[Endpoint details and examples](web-ui-resources.md#tasks-sprint-board).

- GET|POST `/tasks`
- GET|PATCH `/tasks/board`
- GET|PATCH|DELETE `/tasks/:id`
- PATCH `/tasks/:id/projects`
- POST `/tasks/:id/resources`
- DELETE `/tasks/:id/resources/:resourceId`
- POST `/tasks/:id/sessions`
- DELETE `/tasks/:id/sessions/:sessionId`
- GET `/tasks/:id/versions` (owner or admin history; session-linked viewers receive an empty list)
- POST `/tasks/:id/versions/:versionId/revert` with `{ "confirm": true }` after the user confirms the revert. Requires owner or admin and task write access. Stale session placement or unavailable references prevent restoration.

## Projects for agents and plugins (scoped manager)

`Authorization: Bearer <scoped token>`, **global scope only** (folder and
session tokens get `403`). Reads need `read_all` or `manage_projects`; writes
need `manage_projects`. Web sessions, service credentials, session recording
tokens and the admin token are not accepted. `manage_projects` is a new flag
(v0.2.2): tokens minted before it existed do not get it implicitly; mint one
with `scripts/pcp-operator.js scoped-token create --permission manage_projects`
or in the token manager.

The token creation API preserves an explicitly selected `manage_projects`
permission on global tokens. Releases before v0.4.4 dropped this field during
request validation even when the UI checkbox was selected. After upgrading,
create a replacement global token with **Manage projects** enabled; existing
tokens are not automatically granted additional permissions. Folder and
session tokens still cannot manage projects.

### GET|POST `/manager/projects`

`GET` lists projects with their workspaces. `POST` finds or creates a project
(idempotent) and adds new remotes and aliases:

```json
{
  "canonical_key": "git:github.com/owner/repo",
  "display_name": "repo",
  "git_remotes": ["git@github.com:owner/repo.git"],
  "aliases": ["name:old-folder-name"],
  "workspace": { "device_id": "win-1a2b3c4d", "device_kind": "windows", "directory": "D:\\work\\repo", "default_branch": "main", "seen_at": "2026-11-05T10:00:00Z" }
}
```

`canonical_key` defaults to `git:<first remote>` or `name:<display_name>`.
Lookup is by canonical key, then the alias table, then any matching remote
(case-insensitive). Response: `{ project, created, remotes_added,
aliases_added, alias_conflicts, workspace }` (`201` when created).

### GET `/manager/projects/resolve?remote=&directory=&device_id=&name=`

Resolve a checkout: by remote, then a registered workspace directory (on
`device_id` when given; directories are normalized, `d:\x\` = `D:/x`), then
name or alias. `{ found: false }` or `{ found: true, matched_by: "remote" |
"workspace" | "name", project, workspaces }`.

### POST `/manager/projects/:id/workspaces`

Register or refresh this machine's checkout: `{ device_id, device_label?,
device_kind, directory, default_branch?, seen_at? }`. `device_kind` is one of
`openclaw-container`, `linux`, `linux-remote`, `windows`, `macos`; the
directory must be absolute. Unique per (project, device, directory).
`last_seen_at` only moves forward; `default_branch` and `device_label` are
last-writer-wins by `seen_at`.

### POST `/manager/tasks`

Find-or-create a sprint-board task and set its attributes, from a sync plugin:
`{ external_key?, title?, category_id? (folder/topic id), project_id?,
priority? (0-3), expected_turns? (int or null), due_at? (ISO or null),
session_id? }`. `external_key` makes it idempotent; when it matches an existing
task the attributes are updated instead of forking a new one. `session_id`
links that session to the task (one task per session). Response `{ task_id,
created, session_id }` (`201` when created).

### PATCH `/manager/sessions/by-key/:key/context`

Attach the session with this external key to a project and/or set its task
context:

```json
{
  "project_id": "prj_...",
  "context_title": "Deploy the page with GitHub Actions",
  "context_summary": "...",
  "agent_name": "opencode",
  "task_id": "tsk_...",
  "updated_at": "2026-11-05T10:00:00Z",
  "device_id": "win-1a2b3c4d",
  "base_updated_at": { "context_summary": "2026-11-04T09:00:00Z" }
}
```

`agent_name` and `device_id` record which agent on which machine hosted the
session; `task_id` links it to a sprint-board task (`null` unlinks). These are
last-writer-wins. `updated_at` is the plugin's own modification time;
`base_updated_at` (per field, optional) is the field clock the writer last saw.
Response `{ session_id, applied, kept, unchanged, conflicts, clock_skew }`.

### POST `/manager/sessions/by-key/:key/merge-messages`

`{ device_id, agent_name?, messages: [{ external_id, role, content, provider?,
base_model?, provider_timestamp? }] }` (1-50): append-only merge by message id.
`device_id`/`agent_name` are also stamped on the session. Response `{
session_id, appended, duplicates, first_ordinal }`.

### GET `/manager/merge-tasks?status=pending`

Pending AI merge tasks: `{ id, entity_type, entity_id, field, versions: [{
label, value, at, device }], instructions, status }`. Needs `manage_projects`.

### POST `/manager/merge-tasks/:id/complete`

`{ value }`: the agent's merged value. Applied as a fresh write that has seen
the current value (so it is not itself a conflict), the task is completed and
its conflict resolved. `409` when the task is no longer pending.

## Sync conflict policy

Applies whenever the same session or project field is written from more than
one machine (plugins, the web UI as device `web`, AI merges as
`ai-merge:<actor>`). Every write carries `updated_at` (plugin time) and
`device_id`; PCP keeps a per-field clock `{ at, device }` in
`sync_clock_json`.

1. **Last writer wins by plugin timestamp.** A write applies when its time is
   later than the field's clock. Exact ties go to the lexically greater
   `device_id`, so every replica decides the same way.
2. **Clock-skew guard.** A timestamp in the future is clamped to PCP's receive
   time before comparing, so a machine with a fast clock cannot win every later
   edit. More than 5 minutes ahead is also flagged (`clock_skew: true`, and a
   resulting conflict has reason `clock_skew`).
3. **Same value** only advances the clock, so a later stale write with a
   different value still loses.
4. **Reviewable fields** (`context_title`, `context_summary`, project
   `display_name`, `description`): the latest value is kept, and when the
   losing value came from another device that the winner had not seen (no
   matching `base_updated_at`), the losing version is stored in
   `sync_conflicts` (`reason`: `concurrent_edit`, `stale_write`,
   `timestamp_tie` or `clock_skew`) with status `open`, flagged for review on
   the project page. A device editing its own value, or a writer that
   fast-forwards from the current clock, is not a conflict.
5. **Plain fields** (`project_id`, workspace `default_branch` and
   `device_label`) are last-writer-wins without a conflict record; workspace
   `last_seen_at` takes the maximum; remotes and aliases are a union.
6. **Message streams** are append-only: messages with an `external_id` PCP
   already holds for the session are skipped, the rest are appended after the
   existing ordinals in (`provider_timestamp`, `external_id`) order. Nothing is
   overwritten or reordered; for a chronological view sort by
   (`provider_timestamp`, `ordinal`).
7. **AI merge suggestion.** For an open conflict an admin can request a merge
   (`POST /conflicts/:id/merge-request`): PCP stores a pending task with both
   versions; an agent lists it (`GET /manager/merge-tasks`) and posts the merged
   value (`POST /manager/merge-tasks/:id/complete`). PCP never calls a model.
   Alternatively "Keep latest" resolves and "Dismiss" dismisses the conflict.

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
  "instruction": "You are recording this conversation to Personal Context Protocol. ...",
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

## Agent Recording (URL + token)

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

Appends messages to the session bound to the bearer token. Retained for
back-compat; new agents should use `/api/v1/agent/sessions/:sessionId/messages`.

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
definitions, not web search results for "Personal Context Protocol".

## Recording URL origin

The browser UI builds the recording URL from `window.location.origin` (where the
admin opened the app), so it always matches the deployment. Server-side,
`PCP_APP_URL` is used only when it is a valid absolute `http(s)` URL; an
unexpanded template such as the literal `${VERCEL_URL}` is ignored in favor of
the request origin. `PCP_APP_URL` is about constructing absolute URLs, not CORS.

## Export

### GET `/export`

Exports app data as JSON for the UI token holder.

The export omits plaintext tokens.

## Diagnostics

### GET `/diagnostics`

What this deployment actually is, for the UI token holder. `/health` reports
only that the process is up; a deployment can be healthy, authenticate, serve
its data, and still be missing an entire feature line because it was built from
a branch that never received it — from outside, that is indistinguishable from
a bug, because the routes simply `404`.

```json
{
  "build": { "version": "0.1.24", "commit": "d351bf85", "branch": "main",
             "runtime": "node v20.11.0", "environment": "production" },
  "database": { "ok": true, "latencyMs": 24, "error": null },
  "counts": { "topics": 6, "sessions": 15, "messages": 258, "events": 312, "active_tokens": 3 },
  "migrations": [{ "version": "001_initial", "appliedAt": "..." }],
  "config": [{ "key": "PCP_INSTANCE_SECRET", "severity": "error", "problem": "is not set" }],
  "features": [{ "id": "scoped-tokens", "label": "Scoped tokens and manager API",
                 "migration": "008_scoped_tokens", "present": true,
                 "routes": ["/api/v1/tokens"], "description": "..." }]
}
```

Feature presence is decided by the migrations the database reports, not by the
version number: two branches can share a version and differ completely in
content, which is precisely what makes a version alone untrustworthy here.

Each probe is isolated, so a database that is down still yields a report saying
so rather than a `500` that says nothing.

### GET `/events`

Recorded PCP activity, newest first. Admins can see all entries. Members can
see entries for sessions they can access.

- `limit` (1–200, default 50) and `page` (1–1000, default 1) control pagination.
- `action`, `actor`, and `session_id` are exact filters.
- `q` matches literal text case-insensitively in the action, actor, session ID,
  session title, and JSON details. The server trims it to 120 characters.

The response contains `events`, `limit`, `page`, `query`, and `has_more`.
When `q` is set, entries include `details_text` so the UI can highlight the
matches in the same representation the server searched.

## Execution and image attachments (0.4.0)

- `POST /api/v1/service/execution`: channel service credential plus
  `{session_key, tool_name}`. Requires the exact delegated broker agent key,
  an active grant and current operator policy. Returns `allowed`, `agent`,
  `expires_at`; failure denies execution. Never accepts ingress credentials.
- `GET /api/v1/sessions/:id/attachments`: Casdoor UI authentication and
  session authorization; returns message IDs and attachment metadata.
- `GET /api/v1/attachments/:id/content`: the same authorization on every read;
  sanitized WebP bytes, private/no-store, never a public hash lookup.
- Broker signed `message.media`: optional array of `{name, data}` (base64),
  maximum four images and six MiB total decoded input, twelve MiB request.
- Native `/api/v1/service/sync` accepts optional `media` entries with
  `{name, data, message_index}`. Writes only to the grant's home session.

Images are re-encoded without metadata and bounded by pixels/frames; unsupported
or malformed images are rejected. The server stores only sanitized derivatives.

- `POST /api/v1/service/attachments/content`: channel credential and live grant,
  `{session_key, attachment_id}`; returns sanitized image data only within the
  grant readable set. The `pcp_attachment` tool uses this route.

Voice media entries use `kind: "audio"` with mono 16 kHz 16-bit PCM WAV. Image entries omit kind or use `image`. `/service/execution` also authorizes `pcp_execute` and returns a server-derived workspace key to the trusted runner.

## Outbound media and delivery evidence (0.4.2)

`POST /api/v1/service/broker/turns/complete` accepts optional `media` entries
with `{name,mime_type,data}`. PCP validates types/size, records sanitized image
bytes or recognized audio/video against the assistant message, and returns the
exact delivery bytes plus SHA-256. A media-only reply is valid.

`POST /api/v1/service/broker/delivery` accepts signed ingress receipts
`{turn_id,event_id,status,attachment_count}`. Status is `adapter_accepted` or
`failed`; the same ingress credential must own the completed turn. Repeated
event IDs insert once. Adapter acceptance is not recipient-display confirmation.

## Delegated coding work

`POST /api/v1/service/work` registers an OpenCode child with a live delegated
parent grant and accepts sequenced progress/terminal updates for 24 hours.
The child, parent, credential and signed delivery route stay bound.
`POST /api/v1/service/broker/work` accepts signed ingress polls with
`{after,id,nonce,ts}` and returns only that ingress credential's work updates.
Destinations originate from the signed platform stamp, never from model output.

## Connections, presence, and session files

See [connection and presence APIs](protocol-connections.md) for device pairing,
credential lifecycle, session continuation, presence, notifications, scoped search,
and session file import/export.

## Session lifecycle and context reads (0.4.19)

See the [lifecycle, hierarchy and delegated assignment endpoints](protocol-connections.md#session-lifecycle-and-context-reads-0419).

## Approval decisions

See the [Approval contract](protocol-connections.md#approval-decisions) for
the owner inbox at `/api/v1/approvals`, its signed-in latest message view at
`/api/v1/approvals/:id/context` and the bound writer endpoint at
`/api/v1/plugin/approvals`. A browser login and the original active writer
have distinct roles.
