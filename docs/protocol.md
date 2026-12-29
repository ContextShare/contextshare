# API Reference

Base path: `/api/v1`

The [profile and security APIs](#profile-and-security) cover personal usage,
browser sessions, recovery credentials and provider configuration.
The [component APIs](protocol-components.md) cover Settings, session timing,
personal analytics, task binding review and repair, task prompts, rules and
index status. See the [connection and file APIs](protocol-connections.md)
for session files, resume, sharing and device discovery via
`GET /api/v1/plugin/capabilities`.

[Task context](task-context.md#retrieval-levels) covers L1 validators,
L2 and L3 discovery, direct history and independent description cursors.
A fresh read grant includes a small binding to the active session and
task so explicit reads can skip L1.

## Authentication

Agent and manager endpoints accept the credential issued for their scope.

```http
Authorization: Bearer <token>
```

The web UI uses a [browser session](#human-sign-in-oidc). Its routes reject
agent recording tokens and scoped manager tokens. The legacy administrator
Bearer token requires `PCP_BREAK_GLASS_ADMIN_LOGIN=1`. A deployment with
this switch off returns `401 BREAK_GLASS_DISABLED` for Bearer authentication
on UI routes. Omit the Authorization header when using a browser session.

- Administrators can manage sessions across the instance. Other members
  have access to their own sessions and sessions linked through a claimed
  principal. Group sessions require administrative access. Individual
  routes can further restrict access to an owner or a sign-in method.
- Cookie-authenticated `POST`, `PUT`, `PATCH` and `DELETE` calls must send
  the value of `__Host-pcp_csrf` in `X-PCP-CSRF`. A missing or mismatched
  value produces `403 CSRF_REJECTED`.
- A personal recovery session permits a limited set of writes, including
  creating or editing tasks, correcting messages and working on documents
  and task files. Credential changes, plugin binding, approvals, rules,
  project assignments and permission changes require provider sign-in.
  Other writes are denied by default with `403 OIDC_SIGN_IN_REQUIRED`.

See [account resume](protocol-connections.md#account-resume) for child
launches and the owner-only session resume preview.

## Local startup

The browser offers a plain task ID for handoff. It never contacts a local
launcher. Session rows link to the PCP recording.

Legacy clients receive HTTP 410 for both `POST /tasks/:id/launch` and
`POST /plugin/task-launch`. The strict `POST /plugin/lifecycle` schema rejects
`launch_ticket` with HTTP 400, even for an unexpired ticket. A locally started
plugin may still register a session and report its lifecycle.

## Error Shape

```json
{
  "error": "Unable to append messages: AI session recording / append message transaction - session lookup failed",
  "code": "INTERNAL_ERROR"
}
```

Use the HTTP status and the available `code` for error handling. Some
security endpoints return only a code or a generic error to avoid exposing
account or deployment details.

## Public And Setup

### GET `/health`

Reports process availability with `status: "ok"`, `version`,
`database: "pending"` and `build` containing `commit` and `target`.
Use the setup probe to check whether the service can initialize its database.

### GET `/setup/status`

Ensures the schema is available, reconciles a configured administrator
token and returns `initialized`, `needs_migration`, `debug_enabled` and the
instance `version` when present. With debugging enabled the response also
includes `env_admin_token_configured` and `config_issues`. The public
`/server-status` page offers a retry when the probe fails. Check the body
for `error` or `code` even on HTTP 200. A failed probe such as
`SETUP_STATUS_PROBE_FAILED` cannot establish that setup is pending.

### POST `/setup/init`

Initializes an instance before its first administrator sign-in. This is
the fallback for deployments where automatic setup did not run. A
successful response includes `success`, `initialized`, `ui_token`,
`env_admin_token_configured` and `message`.

- When `PCP_ADMIN_TOKEN` is configured, the server reconciles that
  credential and returns `ui_token: null`.
- Otherwise the server returns the generated first-login token once and
  prints it in the server log. Protect that log and rotate the credential
  immediately. The setup page holds the returned token in memory only.
- Before the first administrator sign-in, a missing credential on an
  existing instance can be replaced with `credential_recovered: true`.
  An existing generated credential cannot be retrieved again.
- After the first administrator sign-in, requests fail with
  `400 ALREADY_INITIALIZED` even if the administrator later turns debug
  mode on. See [deployment recovery](deployment-vercel-neon.md#admin-token-recovery).

## Human sign-in (OIDC)

The browser routes `/auth/login`, `/auth/callback`, `/auth/recovery` and
`/auth/logout` live at the site root. The configuration and identity APIs
use the usual `/api/v1` prefix.

### GET `/auth/login?next=/path`

Starts authorization with a same-origin return path, `state`, `nonce` and
PKCE (S256). The server stores the request for ten minutes and sets
`__Host-pcp_oidc` before a 303 redirect to the provider. A disabled
provider redirects to `/login?auth_error=OIDC_DISABLED`. A GET always
requests a fixed twelve-hour session.

### POST `/auth/login`

Submit a same-origin `application/x-www-form-urlencoded` form containing
`next` and a single `remember_hours` value. Omit the preference or use
`0` for fixed expiry. Values `12`, `24`, `48` and `72` select a rolling
inactivity window in hours. The server saves the choice in its one-time
login state. Invalid or repeated choices fail with `LOGIN_START_FAILED`.

### GET `/auth/callback`

Consumes the saved state once, checks the state and PKCE exchange, verifies
the ID token signature, issuer, audience, expiry and nonce, and checks
group membership. Sign-in requests use `prompt=login`. If the provider
supplies `auth_time`, a time more than one minute before the request is
rejected. A missing required group produces `GROUP_REQUIRED`.

On success the server revokes the previous browser session, issues
`__Host-pcp_session` (HttpOnly) and `__Host-pcp_csrf` (readable by the
client), and redirects to the saved destination. Both cookies use Secure
and SameSite=Lax. A [provider settings trial](#profile-and-security)
uses a separate one-time state and returns to `/profile?provider=saved`
or `/profile?provider=failed`.

### POST `/auth/recovery`

A signed-out browser sends same-origin JSON `{ "token": "<one-time token>" }`
with `X-ContextShare-Recovery: 1` and no Authorization header. The server
uses the local provider policy and the account's last verified groups
without contacting the provider. An unreadable policy prevents sign-in.
A successful transaction consumes the token, creates a fixed one-hour
browser session and returns `{ "signed_in": true }`. Rejected attempts get
`401 RECOVERY_DENIED`. Eight failures against a live token selector block
further attempts for the remainder of its fifteen-minute window.

### POST `/auth/logout`

Revokes the current session after a CSRF check and clears the cookies.

### GET `/auth/config`

Public login configuration includes `oidc_enabled`, `oidc_error` and
`break_glass_enabled`. With debug enabled the error may identify missing
configuration keys. With debug off a disabled provider gives a generic
message.

### GET `/auth/me`

Returns `user_id`, `display_name`, `picture_url`, `is_admin`, `method`,
`session_expires_at` and `server_time`. Browser sessions also include
`remember_hours` and `device_id`. Methods are `oidc`, `recovery` and
`break_glass`. Timestamps use ISO 8601 UTC. The expiry is the ContextShare
session deadline and is null for break-glass access. Reads never extend
a session. Anonymous requests receive HTTP 401.

## Profile and security

### GET `/profile`

Returns `account_url` and `stats` for the current account. Both are null
for a break-glass administrator. An unavailable provider account link can
also be null independently of the statistics.

| Fields in `stats` | Scope |
| --- | --- |
| `registered_at`, `last_login_at` | Account creation and last provider sign-in |
| `sessions`, `archived`, `messages` | Owned, visible, non-group sessions including archived sessions, the archived subset and their messages |
| `tasks`, `completed_tasks`, `projects`, `archived_projects` | Owned totals and their completed or archived subsets |
| `devices` | Distinct devices with active account-wide plugin or helper upload credentials |
| `storage_bytes`, `storage` | Logical content bytes and the breakdown by `messages`, `summaries`, `attachments`, `descriptions` and `task_files` |

Storage counts each owned task file revision once, including the current
version. It excludes database indexes and other physical storage overhead.
Administrators see their own totals here.

### GET and POST `/profile/devices`

Requires an OIDC browser session. GET returns `user_id`, `current_device_id`
and the owner's unexpired `devices`. Each row includes `device_id`, `label`,
`method`, `remember_hours`, `signed_in_at`, `renewed_at`, `expires_at` and
`reauthenticate_at`. These UUIDs identify browser sessions. Plugin device
IDs have a separate scope.

POST accepts one of two JSON actions, each with the displayed
`current_device_id` and the usual CSRF header.

- `renew` refreshes the current remembered session after foreground
  interaction. The new deadline is the earlier of the selected idle
  window from now and 720 hours from sign-in. The response refreshes both
  cookies and returns `device_id`, `user_id`, `session_expires_at` and
  `server_time`. Fixed sessions return HTTP 409. Polling and ordinary
  reads never renew a session.
- `revoke` also requires the `device_id` of another active session and
  returns `{ "revoked": "<device UUID>" }`. Use logout for this browser.
  A stale current device gets HTTP 401 and an unavailable target gets 404.

### GET and POST `/profile/recovery`

GET requires an OIDC session and returns `can_manage` and `active`, either
null or an object with `revision` and `expires_at`. A change requires a
same-origin JSON POST within ten minutes of OIDC sign-in. A stale revision
gets `409 RECOVERY_CHANGED`. Reload before attempting another change.

- Send `action: "generate"`, the current UUID `revision` (null if absent),
  `days` of 1, 7, 14 or 30 and a `contribution` of 64 lowercase hexadecimal
  digits. The browser hashes interaction samples with Web Crypto randomness.
  The server adds independent randomness and returns `token` only in this
  response. Replacement retires the previous token.
- Send `action: "revoke"` with the active `revision` to remove it.
  The response has `active: null`.

### GET and POST `/profile/provider`

GET requires OIDC sign-in. Members receive `enabled` and the active
`issuer` when available. Administrators can also see `redirectUri`,
`clientId`, `requiredGroup`, `adminGroup`, `revision`, `canManage`,
`override` and `managed`. The API never returns the client secret.

An administrator who signed in within ten minutes can stage a same-origin
JSON POST with `revision`, `clientId`, `requiredGroup`, `adminGroup` and
an optional `clientSecret`. Changing the client ID requires a new secret.
To restore deployment settings, send `revision` and `reset: true`.
The deployment pins the issuer and redirect URI. `PCP_OIDC_USE_ENV=1`
forces deployment settings and disables editing.

Follow the returned `url` in the same browser within ten minutes. The
candidate must authenticate the same subject with administrator privileges
before it can replace the current settings. A stale revision or failed
trial leaves the active configuration in place. A successful change
clears pending sign-ins. Group changes also end all other browser sessions
and reset other users' administrative roles until they sign in again.
Changing a group or client ID invalidates unused personal recovery tokens.
See [OIDC configuration and recovery](auth-oidc.md).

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

An OIDC administrator or enabled break-glass administrator can set
`new_token` in a JSON body. A personal recovery session cannot rotate the
administrator credential. When `PCP_ADMIN_TOKEN` owns it, the server
returns `409 ENV_TOKEN_CONFIGURED`.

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

A project can have several Git remotes and several checkout directories
on each device. Directories can overlap across projects. Each recording
has at most one direct project assignment.

### List, create and inspect projects

- `GET /projects` returns up to 1,000 visible `projects` by most recent
  update and the count of visible active `unassigned_sessions`. Each
  project includes `editable`, `session_count`, `last_activity_at`,
  `workspace_count` and `device_kinds`.
- `POST /projects` accepts the [project registration fields](#projects-for-agents-and-plugins-scoped-manager).
  Members can register their own projects. A conflicting identity returns
  `409 CONFLICT`. The response includes `project`, `created` and
  `alias_conflicts` with HTTP 201 for creation or 200 for an existing project.
- `GET /projects/:id` returns `project`, `workspaces`, up to 2,000 visible
  `sessions` and open `conflicts`. Editors receive `revision`, `instances`,
  `curated_remotes`, `curated_workspaces` and checkout details. Other
  readers get an empty workspace list.

### Edit a project definition

An owner or administrator can make incremental changes with
`PATCH /projects/:id` using `display_name`, `description`,
`add_git_remotes` or `add_aliases`. Use `POST /projects/:id/workspaces`
to register one checkout.

Use `PUT /projects/:id` for a complete edit. Copy the 64-character
lowercase hexadecimal `revision` from the detail response and send all
five fields. Omitting a checkout from the submitted list removes it.
The request body is limited to 1 MiB.

```json
{
  "revision": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "display_name": "Workspace tools",
  "description": null,
  "git_remotes": ["github.com/example/tools", "git.example.org/team/tools"],
  "workspaces": [
    {
      "device_id": "win-main", "device_kind": "windows",
      "device_label": "Desktop", "directory": "D:/work/tools", "default_branch": "main"
    },
    {
      "device_id": "build-1", "device_kind": "linux-remote",
      "device_label": null, "directory": "/srv/tools", "default_branch": null
    }
  ]
}
```

The trimmed name takes 1–200 characters. The description can be null or
up to 4,000 characters. Supply up to 200 remotes and 200 workspaces. The
server normalizes and deduplicates remotes. Each workspace needs an
absolute OS-appropriate path, a consistent device kind and a distinct
device and normalized directory pair. Device IDs start with a letter or
digit and can contain letters, digits, dots, underscores, colons and
hyphens up to 80 characters. Omit server IDs, activity times and clocks.

A successful edit returns `success: true` and the `changed` field names.
A stale revision returns `409 PROJECT_CHANGED`. Reload the definition
before merging changes. A heartbeat alone leaves the revision valid.
Use [private conditional rules](protocol-components.md#private-conditional-rules)
for a project prompt and its version history.

### Review unassigned sessions

`GET /projects/assignments` returns a consistent snapshot of available
`projects` with `id`, `name`, `key` and `maintenance_device_id`, plus eligible or blocked
`sessions`. Each row has `id`, `title`, `task_id`, `device_id`, `agent`,
`blocked`, suggested `project_id`, `reason`, `candidates` and `revision`.
Only visible, unarchived and unassigned sessions appear. Nonadministrators
see only their own rows. Group, public, locked and pending-approval
sessions are blocked.

Each registered account upload device has a default maintenance project
covering all its local drives. Its identity is the account and device ID.
Re-enrollment keeps the same project and any custom name or description.
The project has no Git remotes, aliases or checkout list. An unassigned
session's `maintenance_project_id` identifies its one compatible default,
or is null. Explicitly linking a task to this project requires all active
recordings to belong to that device and account. A continuation from
another device returns `409 MAINTENANCE_DEVICE_REQUIRED`. Remove the local
project link first if the task needs to span devices.

Suggestions consider the nearest applicable task projects, preferring a
primary tag, the parent or continuation source and available remote or
device-specific checkout evidence. Previously cleared assignments, ties,
conflicts and insufficient evidence remain open for review. A selected
project must be active and ownership-compatible. An administrator-owned
recording may also use an unowned project.

`POST /projects/assignments` takes `suggested` and 1–500 distinct
`assignments` in at most 300,000 bytes. Each entry includes the session
`id`, selected `project_id` and its 64-character row `revision`.
The server rechecks the rows in a serializable transaction. Use
`suggested: true` to require the same recommendation or `false` for
a manual choice. Both modes check ownership, revision and blocking
conditions. Review the returned `assigned` and `skipped` session IDs
before retrying.

### Context and conflict review

- `PATCH /sessions/:id/context` updates session context.
- `GET /conflicts?status=open|resolved|dismissed` lists visible conflicts.
- `PATCH /conflicts/:id` records a review and
  `POST /conflicts/:id/merge-request` requests a merge.

## Tasks (sprint board)

[Endpoint details and examples](web-ui-resources.md#tasks-sprint-board).

- GET|POST `/tasks`
- GET|PATCH `/tasks/board`
- GET|PATCH|DELETE `/tasks/:id`
- PATCH `/tasks/:id/projects` replaces project links. The Settings review
  sends `only_if_unassigned: true` to protect existing and newly inferred
  links. Refresh the task on HTTP 409 before trying again.
- POST `/tasks/:id/resources`
- DELETE `/tasks/:id/resources/:resourceId`
- POST `/tasks/:id/sessions`
- DELETE `/tasks/:id/sessions/:sessionId`
- GET `/tasks/:id/versions` (owner or admin history; session-linked viewers receive an empty list)
- GET `/tasks/:id/versions?field=task` returns five saved revisions, current editable fields, read-only status and the reviewed row revision for an owner or administrator. Use `field=description` for description changes only. Pass the response’s `next` value as `before` for older rows.
- POST `/tasks/:id/versions` with `{confirm:true, version_id, expected_revision}` to restore the selected saved fields. Include a complete `draft` for an edited revision. Only title, description, priority, expected turns, due date and completion are editable. A changed head or an unchanged submission returns 409. Access and relations stay intact.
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
Explicit identities can match canonical keys or aliases. For discovery
the server checks active remotes and any supplied checkout against the
saved definition. Proposed aliases are additions. The response contains
`project`, `created`, `remotes_added`, `aliases_added`, `alias_conflicts`
and `workspace` with HTTP 201 on creation. Ambiguous or disallowed
registrations return `409 PROJECT_DEFINITION_CONFLICT`.

### GET `/manager/projects/resolve?remote=&directory=&device_id=&name=`

Give at least one of `remote`, `directory` or `name`. Include `device_id`
to restrict directory matching to a particular machine. A root matches
itself and its descendants at directory boundaries. Windows paths compare
case-insensitively. When remote and checkout evidence are available the
server combines them and chooses the longest compatible root. A tie or
conflict returns `{ "found": false }`. With no candidates, a name or alias
may resolve the project if the reviewed definition permits it.

A match returns `found: true`, `matched_by`, `project` and `workspaces`.
The value of `matched_by` is `remote` (including a combined match),
`workspace` or `name`.

### POST `/manager/projects/:id/workspaces`

Register a checkout with `device_id`, `device_kind` and an absolute
`directory`. Optional fields are `device_label`, `default_branch` and
`seen_at`. Kinds are `openclaw-container`, `linux`, `linux-remote`,
`windows` and `macos`. For automatic registrations, the newest observation
can update the label and branch. After a human curates the workspace
list, a scoped client can only advance `last_seen_at` on a matching
checkout with the same device kind. A curated remote list also prevents
scoped clients from adding unapproved remotes.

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
definitions, not web search results for "ContextShare".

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

### GET and PUT `/admin/settings`

An administrator can read `settings` and `deployment`. The latter includes
`debug.enabled` and `debug.revision`. Use that separate revision to
change debug mode with a JSON PUT.

```json
{ "revision": 1, "debugEnabled": true }
```

Success returns `debug` with its new `enabled` and `revision`. A stale
revision returns HTTP 409. The first administrator sign-in switches
debugging off once. Later sign-ins preserve the administrator's choice.
Enabling debugging cannot reopen first-time setup.

### GET `/diagnostics`

Authentication is required. Members always receive only
`debug_enabled: false` and `build.version`. Administrators receive this
same response unless the debug policy is readable and enabled.

```json
{
  "debug_enabled": true,
  "build": { "version": "0.4.58", "commit": "d351bf85", "branch": "main",
             "runtime": "node v20.11.0", "environment": "production" },
  "database": { "ok": true, "latencyMs": 24, "error": null },
  "counts": { "topics": 6, "sessions": 15, "messages": 258, "events": 312, "active_tokens": 3 },
  "migrations": [{ "version": "001_initial", "appliedAt": "2026-06-22T22:50:00Z" }],
  "config": [],
  "features": [{ "id": "core", "label": "Core recording",
                 "migration": "001_initial", "present": true,
                 "routes": ["/api/v1/health", "/api/v1/topics", "/api/v1/sessions"],
                 "description": "Topics, sessions, messages and the admin surface." }]
}
```

The migration list determines feature presence. If the database probe
fails after authorization, `counts` can be null and `migrations` empty.
An outage that prevents authentication or reading the debug policy can
prevent the full report entirely. Event visibility is independent of this
setting.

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

## Chat and image attachments

- `POST /api/v1/service/execution` always returns HTTP 403 with
  `allowed: false`. A legacy grant cannot authorize tools.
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

Voice media entries use `kind: "audio"` with mono 16 kHz 16-bit PCM WAV. Image entries omit kind or use `image`.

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
credential lifecycle, session continuation, presence, [inbox and provider subscriptions](protocol-connections.md#notifications), scoped search,
and session file import/export.

### GET, POST and PATCH `/plugin-instances`

GET lists the signed-in account's `instances` and the advertised `release`.
The API returns the full list, including revoked and expired connections,
ordered by last confirmed sync, last contact, creation time and ID, newest
first. Each entry includes `id`, `device_id`, `label`, `client_type`,
`purpose`, `session_id`, `expires_at`, `desired_config`, `revision`,
`report`, `last_seen_at`, `last_confirmed_sync_at`, `revoked` and
`outdated`. Last contact records a check-in. Last confirmed sync requires
a confirmed upload.

POST and PATCH require a personal OIDC session and CSRF. POST creates
a manual credential for one owned, unarchived, non-group session.

```json
{
  "label": "One-hour import",
  "device_id": "import-1",
  "client_type": "manual",
  "session_id": "ses_1797752599552_1c1682ed",
  "purpose": "upload",
  "expires_in": "1h",
  "config": { "schema_version": 1, "sync_enabled": true, "poll_seconds": 60 }
}
```

Upload accepts `1h` or `24h`. Resume requires `1h`. HTTP 201 returns
`id`, the one-time display of `token`, `revision: 1` and `expires_at`.
Use device pairing for a persistent plugin or helper.

PATCH takes `id`, the current integer `revision` and exactly one of
`label`, `config` or `revoke: true`. A label has 1–80 trimmed characters.
Polling accepts 30–300 seconds. Model and reasoning settings normalize
to null. Renaming preserves credentials, device identity, sync settings
and grants. Success returns `ok: true` and the incremented `revision`.
Reload on `409 INSTANCE_MISSING_OR_REVISION_CHANGED`.

### POST `/plugin/check-in`

Use an active instance Bearer credential. Send a protocol 1 report with
`plugin_version`, `agent_version`, `platform`, `capabilities`,
`applied_revision`, `config_state`, nullable `effective_model` and up to
50 structured `diagnostics`. The optional `sync_pending` count defaults
to zero. A future applied revision returns `409 UNKNOWN_CONFIG_REVISION`.

The response includes `instance_id`, `device_id`, `revision`,
`credential_expires_at`, `client_type`, `purpose`, `session_id`, `config`
and `release` with `update_available`. The flag compares the installed
plugin with the advertised release. Manual connections are excluded.
Checking for updates does not install one.

An account-wide plugin or helper with sync enabled may receive
`workspace_roots` with `version: 1` and instance-specific hashed `keys`.
The adapter can compare paths locally and submit up to 64 distinct
`workspace_keys` on a native lifecycle start without `session_id` or
`resume_from`. The server checks the keys against the current project
catalog before assigning a project. Stale or unrelated roots leave the
recording available for review. No raw working directory is required
in this report.

The reserved `<local-disk>` key uses the same instance-specific hash.
Codex can return it when a local directory has no matching checkout.
The default applies only to recognizable computer maintenance work, such
as Windows optimization and storage management. Explicit task links,
parent evidence and repository matches take priority. UNC shares supply
no local-drive evidence. This classification grants no filesystem access.

## Session lifecycle and context reads (0.4.19)

See the [lifecycle, hierarchy and delegated assignment endpoints](protocol-connections.md#session-lifecycle-and-context-reads-0419).

## Approval decisions

See the [Approval contract](protocol-connections.md#approval-decisions) for
the owner inbox at `/api/v1/approvals`, its signed-in latest message view at
`/api/v1/approvals/:id/context` and the bound writer endpoint at
`/api/v1/plugin/approvals`. A browser login and the original active writer
have distinct roles. See [pinned demo options](components/approval.md#compare-sample-interfaces).

## Component data and owner changes

See [session measurements](plugin-protocol.md#session-measurements) for
the opt-in Codex and OpenCode event upload and capability negotiation.
See the [component API reference](protocol-components.md) for the
private project and task rule library, path previews, publication,
task files, Settings-only storage maps and session outcome checks. Git mirrors remain separate
from published additions. A registered writer can confirm and rate an
`X-PCP-Retrieval` receipt through
[`POST /api/v1/plugin/context-feedback`](protocol-components.md#context-receipts).

## Decide conditional rules

With Conditional Rules installed and enabled, `POST /api/v1/plugin/rules`
accepts an authenticated device writer's `session_id`, `run_id`, `task_id`,
opaque L1 candidate `key` and boolean `applies`. Supply `evidence` for a session check.
Refresh L1 and use only `rules.text`. To report use, send the same binding and
key with `receipt`, `applied` and `evidence` after acknowledgement. Context tokens
are read-only. Matching retries are idempotent. See [rule evidence and writer
requirements](protocol-components.md#private-conditional-rules) for scope and conflicts.

A signed-in owner may use `PUT /api/v1/rules/library` with
`action=approveOverride`, the rule ID and revision, project ID, task ID,
candidate key, session ID, a reason in `rationale`, `applies`, and
`minutes` from 1 to 1,440. Use `action=revokeOverride` with the same
identity fields and `overrideId` to withdraw one approval. Both actions
require the owner's web session and CSRF token. Agent tokens cannot approve
exceptions.
