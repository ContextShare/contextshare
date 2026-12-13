# Connection, presence, and session file APIs

## Account resume

`GET /api/v1/sessions/:id?resume=1` adds `resume` for the signed-in owner:
parent, last launch, sync state and a revision digest. No token is minted.
On `POST /api/v1/plugin/lifecycle` use `action: start`, `native_id`, `run_id`,
`resume_from` (source session ID) and optional `expected_parent`. Do not supply
project or native parent hints. A changed parent or reused thread returns 409;
inaccessible sources return 404. The authenticated device may read its owner's
active non-group sessions. It gets upload authority only for the new destination.
New continuations use a fresh native thread on the original task. A retry of
a historical child-task continuation preserves that placement. Reusing a
native thread on another device for the same account and agent returns 409.
When sharing is restricted, only the selected source is available for resume.
Request a new context grant each turn. `GET /api/v1/agent/context` includes
`continuation` with source and parent IDs, revision, sync state and recent turns.

## Session sync presence

`POST /api/v1/manager/sessions/by-key/:key/presence` records a plugin heartbeat
for an existing session. Use a global or matching folder token with
`create_sessions`. Send `reporter` (`codex` or `opencode`), a random UUID `run`,
`start` (true for the first report of a new run), and `state` (`synced`,
`unsynced`, or `closed`). The server timestamps arrival. Renew every 5 seconds;
close on a normal exit. A heartbeat may include `activity` (`working` or
`idle`) and a stable `completion_id` for a finished turn. A completion can
also be posted with just `reporter` and `completion_id`. Success is 204.
A 409 means the lease ended or a new run replaced this one. Stop renewing it.

`POST /api/v1/plugin/presence` accepts bound Codex instance credentials. Send
`native_id`, an optional `lease` (`run`, `start`, `state`, optional `activity`),
and up to 32 stable `completions`. A report must include a lease or completions.
The instance can report only for its own device-scoped session with sync enabled.
A `synced` lease requires `source_fingerprint` matching PCP's confirmed receipt.
The response contains `lease_accepted`, which is false for a superseded lease.
Repeated completion IDs are recorded once per session and reporter.

`GET /api/v1/presence` is an authenticated, non-cacheable UI snapshot. It maps
visible session IDs to activity and sync warnings (`live`, `problem` or absent)
and visible task IDs to fresh activity (`live` or absent). `sessionSeenAt` and
`taskSeenAt` carry the latest non-idle, non-closed heartbeat in milliseconds;
`asOf` is the server clock for the snapshot. The UI polls every 5 seconds and
refreshes on return to the tab. Idle reports maintain the connection but do
not light a session, task or parent. Older reporters without an activity field
use heartbeat freshness. The fallback lease is 65 seconds. A closed or never-monitored session
is neutral in the activity lights. `connection` maps monitored sessions to
`working`, `idle`, `connected`, `lost`, or `closed`. When several reporters
cover a session, any fresh lease takes precedence over expired or closed leases.
Only the task's session table displays the sync warning. The
dashboard and task ancestors show live activity independently of transcript
sync.

### Bark notifications

Bark settings require a PCP account and UI CSRF protection for writes. Device
keys are write-only and encrypted at rest. Devices have independent nicknames
and event subscriptions. An existing saved key appears as **Bark device**.

- `GET /api/v1/notifications/devices` lists `{ devices }` for the signed-in user.
- `POST /api/v1/notifications/devices` creates a device with `nickname`,
  `device_key`, and `subscriptions`. `PUT /api/v1/notifications/devices/:id`
  edits those fields. Omit `device_key` to keep the saved key.
- `DELETE /api/v1/notifications/devices/:id` removes that device and clears its
  pending deliveries. Existing history remains accessible.
- `POST /api/v1/notifications/devices/:id/test` sends a rate-limited test to the
  saved key and records the outcome. Success means Bark accepted the push.

The original `/api/v1/notifications` settings and `/api/v1/notifications/test`
endpoints continue to operate on the legacy device slot.

- `session.connection_lost` fires when the last active reporter lease expires.
- `session.completed` fires when a local client reports a completed turn.
- `task.created`, `task.renamed`, `task.moved` cover creation, title changes,
  and moves across categories or parent tasks.
- `task.updated` covers deadlines, importance, stage, descriptions, expected
  turns, and projects. One update groups the names of the changed fields.
- `plugin.outdated` (Plugin update available) is opt-in per Bark device. The
  first outdated check-in with subscribers queues one event per instance and
  advertised plugin release, shared by the owner's subscribed devices. Each
  attempt rechecks ownership, credential validity, subscription and version.
  Upgrades and superseded releases suppress pending pushes.

`POST /api/v1/plugin/check-in` returns `release.update_available` for a reported
plugin or helper version below the server's advertised release. The signed-in
`GET /api/v1/plugin-instances` snapshot computes `outdated` from the last report
even while offline. Expired, revoked, manual and unreported connections do not
show an update. Publishing a tag alone does not change the advertised version.

`GET /api/v1/notifications/history` returns `{ history, next_cursor }`. Pass
`group_by=event` for one record per event with its device attempts nested inside.
Pass `device_id` to filter to one device. Use `limit` (1–50, default 20) and
pass the `next_cursor` value as `before` with the same filters to read older
results. A null cursor means there are no older results. Each attempt includes
a timestamp, device nickname, attempt number, and `sent`, `retrying`, `failed`,
or `skipped` status. History from before event grouping remains visible as
individual records.

`POST /api/v1/notifications/dispatch` is for the PCP notification worker and
requires its derived service credential. It records expired leases, claims
pending deliveries, and checks the subscriber's current access. Docker Compose
runs the worker automatically. Other hosting setups can run
`node scripts/notification-worker.js` with `PCP_NOTIFICATION_APP_URL` pointing
to the PCP origin and `PCP_INSTANCE_SECRET` matching the server.

Dashboard categories and sprintboard topic/project groups rank by their most
recently active session, including heartbeat activity. Empty groups follow
populated groups with activity. Group order is independent of task row sort.

Copying a resume command issues a one-hour transcript-only session token via
`POST /api/v1/sessions/:id/tokens` with `purpose: "resume"`. The command reads
the selected `/r/:id/transcript`; this credential cannot append to it or access
another session. Rendering a task does not mint a token.

On `/projects`, Last updated includes the latest session heartbeat from the
task or its descendants. The list paginates parent tasks and starts with
their children collapsed. Archived tasks stay in their own section.

## Scoped search (web UI only)

`POST /api/v1/search` supports project tags, visible task names, and session
content. Existing requests with only `q` still search sessions in hybrid mode.
`POST /api/v1/search/suggestions` returns permission-scoped keyword completions with counts.
See [scoped search](scoped-search.md) for authentication, query options, result
sections, snippets, and degraded behavior.

## Session JSON files (human UI)

`GET /sessions/:id/document` downloads the complete session as a JSON attachment:
`{ sid, title, summary, messages: [{ ordinal, role, content }] }`, the content
fields of an OpenSearch session `_source`. It reads PostgreSQL so recent
messages do not wait for indexing. No tokens or vectors are exported.

`POST /sessions/:id/document` accepts that JSON or an OpenSearch hit with
`_source`. Browser authentication, session ownership and CSRF are required.
The URL selects the destination; the file's `sid` identifies source messages
only. Appends and duplicate matching are serialized in one transaction. An
empty destination adopts title/summary; existing context and task/category
links are retained. Locked/archived sessions reject uploads. Index-derived
fields are ignored and rebuilt by the indexer.

Limits: 20 MiB JSON, 10,000 messages, 100,000 characters per message, 2,000,000
summary characters. Invalid JSON returns 400, schema failures 422, oversized
bodies 413, and read-only destinations 409. Success returns
`{ success, session_id, imported, skipped, metadata_initialized }`. See
[session files](session-files.md).

Adapter resume credentials: `POST /api/v1/manager/sessions/:id/tokens` accepts
`{"purpose":"resume"}`; see [adapter protocol](plugin-protocol.md#adapter-resume-credentials).

## Connections

See [plugin protocol](plugin-protocol.md) for authenticated settings and sync contracts:
`GET/POST/PATCH /api/v1/plugin-instances`, `POST /api/v1/plugin/check-in`,
`POST /api/v1/plugin/sync`, `POST /api/v1/plugin/handoff`, and the existing manager
receipt alias `POST /api/v1/manager/sessions/by-key/:key/sync-receipt`.
Device binding uses `POST /api/v1/plugin/bind/request`, `POST /api/v1/plugin/bind/status`,
`POST /api/v1/plugin/bind/approve`, and `POST /api/v1/plugin/bind/poll`.
Session continuation uses `POST /api/v1/connections/authorize`; credentials can be
rotated through `POST /api/v1/plugin/rotate`. Standalone clients may use the OAuth
device endpoints under `/oauth/device_authorization` and `/oauth/token`.
