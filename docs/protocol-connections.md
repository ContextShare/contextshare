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
The response contains `lease_accepted`, which is false for a superseded lease,
and the site inactivity cutoff in seconds as `cutoffSeconds`.
Repeated completion IDs are recorded once per session and reporter.

`GET /api/v1/presence` is an authenticated, non-cacheable UI snapshot. It maps
visible session IDs to activity and sync warnings (`live`, `problem` or absent)
and visible task IDs to fresh activity (`live` or absent). `sessionSeenAt` and
`taskSeenAt` carry the latest non-idle, non-closed heartbeat in milliseconds;
`asOf` is the server clock for the snapshot. The UI checks every
`refreshSeconds` (default 5) and on return to the tab. Each fresh reporter
contributes a deadline in `leases`. The browser clears live highlights at
`cutoffSeconds` (default 30) after the last working heartbeat, even between
polls. Site admins can set the cutoff to 20-300 seconds and the refresh
interval to 2-10 seconds. An idle report keeps the connection open and clears
activity for that reporter. Older reporters without an activity field use
heartbeat freshness. Expiry shows Inactive and leaves transcript writer
authority unchanged. A closed or never-monitored session
is neutral in the activity lights. `connection` maps monitored sessions to
`working`, `idle`, `connected`, `lost`, or `closed`. When several reporters
cover a session, any fresh lease takes precedence over expired or closed leases.
Only the task's session table displays the sync warning. The
dashboard and task ancestors show live activity independently of transcript
sync.

The same poll returns two opaque response headers, `X-PCP-Sessions-Revision`
and `X-PCP-Tasks-Revision`. They cover only the caller's visible sessions and
tasks. Recording a message or changing a task binding advances the session
revision even if no plugin has reported a heartbeat. Heartbeat renewal alone
leaves both revisions unchanged. The dashboard uses the session revision to
refresh its list and the selected recording. The board and task detail view
check both revisions so new and reassigned sessions appear while the page is
open. A failed background read is retried without clearing the current view.

## Notifications

In **Settings → Notifications** at `/settings#notifications`, select the
events you want, configure the in-app inbox, Bark devices and email recipients,
then review deliveries grouped by event. Selections apply to future events.

Personal routes require a web session. Browser writes require `X-PCP-CSRF`
and accept at most 16 KiB. Responses are private and uncached. Even an
administrator cannot access another user's events, unread count,
subscribers or tests. The [site SMTP sender](#admin-smtp-sender) and
[worker](#delivery-history-and-worker) use separate authorization.

### Providers and subscriptions

`GET /api/v1/notifications/providers` returns the current user's settings.

| Field | Contents |
| --- | --- |
| `defaults.subscriptions` | The account's default event list |
| `web` | In-app settings |
| `bark.devices` | Named devices with IDs and masked targets |
| `smtp.configured` | Whether the site has a readable, allowed sender |
| `smtp.subscribers` | Named email recipients with IDs, addresses and verification status |

Every destination includes `enabled`, `follow_defaults` and the effective
`subscriptions`. A paused destination keeps its choices. New users start
with no events selected and an inbox that follows their defaults. On upgrade,
existing inbox choices seed defaults and external subscriptions stay custom.

Use `PUT /api/v1/notifications/providers` to replace a selection.

- `{"provider":"defaults","subscriptions":["task.created","session.created"]}`
  updates every following destination in the same transaction. Removing an
  event cancels its pending deliveries on those destinations.
- `{"provider":"web","enabled":true,"follow_defaults":false,"subscriptions":["approval.requested"]}`
  selects only decision requests for the inbox. Set `follow_defaults` to
  `true` to use the saved defaults. Include `subscriptions` on every write.
  The server ignores client copies of that list for following destinations.

| Event | When it fires | Open from PCP |
| --- | --- | --- |
| `approval.requested` | A supported waiter opens a question or submits a new revision after clarification. A retry of the same request or revision creates no duplicate. | `/approvals?id=<id>` |
| `pcp.upgraded` | The server startup check records a newer release. | `/settings#diagnostics` |
| `plugin.outdated` | A plugin or helper reports an older installed version while a destination subscribes. | `/settings#installed-plugins` |
| `session.created` | A new, unarchived session is committed. Only its final owner receives it. Group sessions are excluded. | `/dashboard?session=<id>` |
| `session.connection_lost` | The last active reporter lease expires. | `/dashboard?session=<id>` |
| `session.completed` | A client reports a completed turn. | `/dashboard?session=<id>` |
| `task.created`, `task.renamed`, `task.moved` | A task is created, renamed or moved between categories or parents. | `/tasks/<id>` |
| `task.updated` | A deadline, importance, stage, description, expected turns or project changes. One update groups changed fields. | `/tasks/<id>` |

**Decision requested** can be selected in defaults or per destination. Opening
or marking an alert read leaves the decision untouched. Use **Latest message**
on the [Approval](#approval-decisions) to fetch its current context. External
decision alerts omit the question text and transcript. A valid HTTPS
`PCP_APP_URL` adds the authenticated board link. Dispatch skips questions
whose revision changed or whose current state is no longer open.

**PCP upgraded** uses the startup check described in
[core notifications](components/service-structure.md#server-and-plugin-versions).
**Plugin update available** is independent. `POST /api/v1/plugin/check-in`
reports `release.update_available` and queues the first eligible notification
per instance and advertised plugin release. The worker checks the current
owner, credential, installed version and advertised release before sending.
`GET /api/v1/plugin-instances` can show `outdated` from the last device report
while offline. Expired, revoked, manual and unreported connections have no
update indicator. A Git tag alone does not change the advertised version.

### Web inbox

- `GET /api/v1/notifications/inbox` returns `{items, unread, next_cursor}`. Each item contains
  `id`, `kind`, `title`, `body`, a nullable local `href`, `created_at` and a
  nullable `read_at`. The unread count covers all currently accessible items.
- `PATCH /api/v1/notifications/inbox` accepts `{"id":"123","read":true}`, the corresponding
  `false` value to mark unread, or `{"all":true}` to mark all visible items
  read. Missing or inaccessible IDs return 404.

The bell shows up to eight recent events. **Inbox** in Notifications provides
older pages. The inbox is independent of external delivery attempts.

### Bark notifications

- `GET /api/v1/notifications/devices` lists `{devices}`. Each device has `id`,
  `nickname`, a masked `target`, `enabled`, `follow_defaults` and `subscriptions`.
  Older single-device accounts retain their legacy slot.
- `POST /api/v1/notifications/devices` creates a device with `nickname`,
  `device_key`, `enabled`, `follow_defaults` and `subscriptions`.
  `PUT /api/v1/notifications/devices/:id` updates a device. For older clients,
  omitting `enabled` or `follow_defaults` means enabled or custom, respectively.
  Use a nickname of up to 60 characters and a key of 8–128 letters, digits,
  underscores or hyphens. Omit `device_key` to keep the saved key.
  Replacing it cancels pending work
  for the old key. Unsubscribing cancels queued events of the removed types.
- `DELETE /api/v1/notifications/devices/:id` removes that device and its queued deliveries.
- `POST /api/v1/notifications/devices/:id/test` sends a real test to the saved key. Allow 15 seconds
  between tests on the same device. Bark acceptance is recorded in history.

The original `GET`, `PUT` and `DELETE` on `/api/v1/notifications` and
`POST /api/v1/notifications/test` operate only on the legacy Bark slot.

### Email recipients

1. `PUT /api/v1/notifications/providers` with
   `{"provider":"smtp","nickname":"Work","target":"alex@example.test","enabled":false,"follow_defaults":true,"subscriptions":[]}`
   saves a recipient and returns `{ok,id}`. Include `id` on edits. Each mailbox
   can appear once per account. An administrator must configure a sender
   before tests or verification.
2. `POST /api/v1/notifications/providers/test` with
   `{"provider":"smtp","id":"<subscriber-id>"}` sends a verification code to
   the saved target or a test if already verified. The response includes
   `verification_required`. A shared one-minute limit applies per account.
3. `POST /api/v1/notifications/providers/verify` accepts the subscriber `id`
   and `code` as a six-digit string. Codes expire after ten minutes or five
   failed attempts. A new request invalidates the previous code.
4. Update the recipient with `enabled` set to `true` to start delivery.
   Enabling an unverified target returns 409. To change the address, save
   it disabled and verify the new address. Changing the account profile's
   email also clears prior verifications and pauses delivery.
5. Pause with `enabled` set to `false` or remove with
   `DELETE /api/v1/notifications/providers?provider=smtp&id=<subscriber-id>`.
   Both cancel pending deliveries to that subscriber. Past attempts remain
   available subject to access checks.

### Admin SMTP sender

Only administrators can use `/api/v1/notifications/smtp`. Browser access
requires an administrator OIDC session. The emergency admin token works
only when explicitly enabled. Saving or removing a sender sends no test mail.

- `GET` returns `configured`, `host`, `port`, `tls`, `sender` and `smtp_hosts`.
  SMTP usernames and passwords are write-only.
- `PUT` accepts `host` from `smtp_hosts`, `username`, `password`, `sender`,
  `port` and `tls`. Pair port 465 with `implicit` or 587 with `starttls`.
  See [host restrictions](components/service-structure.md#site-smtp-sender).
- `DELETE` removes the site sender. Replacing or removing it clears pending
  codes and marks undelivered mail skipped. Verified addresses and opt-ins
  remain available when a sender is configured again.

### Delivery history and worker

`GET /api/v1/notifications/history?group_by=event` returns
`{history, next_cursor}`. Each group contains `event_id`, `event_at` and
`attempts` for in-app delivery, queued external notifications and completed
attempts, including retries. Filter with `device_id=web` or a Bark device
or email subscriber ID. Individual logs are read-only. The original endpoint
without `group_by` returns a flat list of recorded external attempts.

Statuses are `queued`, `sent`, `retrying`, `failed` and `skipped`. A pending
delivery cancelled by a settings change ends with `skipped`, including
when a retry was scheduled. For the
inbox, `sent` confirms that the item was stored. For email and Bark, it
confirms provider acceptance. Neither guarantees the user saw the alert.

Both history and inbox accept `limit` from 1 through 50, default 20. For the
next page, pass `next_cursor` as `before` with the same filters. A null cursor
ends pagination. Treat IDs and cursors as strings. Reads recheck ownership
and current access to the linked resource.

`POST /api/v1/notifications/dispatch` requires a derived worker credential.
It handles expired leases, claims queued deliveries and checks current access
and subscriptions. Docker Compose starts the worker. Other deployments can
run `node scripts/notification-worker.js` with `PCP_NOTIFICATION_APP_URL`
pointing to the PCP origin and the same `PCP_INSTANCE_SECRET` as the app.
See [delivery and verification](components/service-structure.md#delivery-and-verification)
for retry behavior and troubleshooting.

## Dashboard and project ordering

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

Limits: 20 MiB JSON, 10,000 messages, 500 KiB of UTF-8 text per message, 2,000,000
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
For [cross-device continuation](session-lifecycle.md#resume-on-another-device),
resume in a new session. The legacy `POST /api/v1/connections/authorize` can
grant temporary Codex activity reporting while the source connection retains
its upload and Approval binding. Credentials can be rotated through
`POST /api/v1/plugin/rotate`. Standalone clients may use the OAuth
device endpoints under `/oauth/device_authorization` and `/oauth/token`.

## Session lifecycle and context reads (0.4.19)

See [the lifecycle contract](session-lifecycle.md) for bodies, permissions and errors.

- `GET /api/v1/tasks/:id/brief`, `PUT /api/v1/tasks/:id/brief`: owner-only structured publication with revision, goal, constraints, acceptance and source message IDs. Writes require CSRF.
- `GET /api/v1/agent/context/search?q=...`: grant-only hybrid search over current authorized source IDs. No global fallback.
- At lifecycle start `adapter` (codex, claude or opencode), `parent_native_id` and `project_key` select an approved parent before creation. Set `launch_key` in the owner policy. History `snapshot` is an opaque UUID bound to a grant and source.

- `POST /api/v1/plugin/lifecycle`: canonical registration, generated metadata, writer start/heartbeat/end.
- `POST /api/v1/plugin/sync`: `run_id` is required after lifecycle management begins.
- `GET /api/v1/tasks/:id/context-policy`, `PUT /api/v1/tasks/:id/context-policy`: optional owner-only subtree override. Inherited settings have revision 0 and default to all account devices when no ancestor override exists. Writes require the expected revision and CSRF.
- `POST /api/v1/plugin/context-grants`: separate short-lived read grant for an authorized active run.
- `GET /api/v1/agent/context?level=L1` returns the home task, its recent changes
  and up to 12 same-task session summaries. Hooks can also set
  `X-PCP-Context-Level: L1`. Include `X-PCP-L1-Revision` and
  `X-PCP-Rules-Revision` to omit unchanged parts independently. Omit the
  level for the compatibility manifest.
- `GET /api/v1/agent/context/tasks?level=L2` lists up to 50 task IDs, titles,
  relationships and eligible session counts. L2 includes the parent, immediate
  siblings and approved bridges. Use `level=L3` for all other tasks in this
  root or a shared owned project. Supply `offset` from `next_offset`.
- `GET /api/v1/agent/context/tasks/:id` retrieves an eligible task by ID
  across the owner's account. The response includes its description, recent
  edits, up to ten session previews and a continuation offset. Use
  `task_id` on source reads to verify task membership. Explicitly addressed
  history excludes system and tool turns. The detail response is capped at
  64 KiB. Each call rechecks the owner and applicable device policies.
- `GET /api/v1/agent/context/sources/:id/messages`: scoped history, `after`, `limit`, `snapshot`.

Read credentials cannot upload, resume, edit tasks, or access topics. Lifecycle
requests reject unknown fields, including all topic fields. Context reads are no-store.

### Agent session hierarchy

On `POST /api/v1/plugin/lifecycle`, account upload connections can report an
immediate spawn with `action: "start"`, the child's `native_id` and the
parent's `parent_native_id` in the same adapter namespace. Use a distinct run
and session per worker. Do not send an ancestor list, depth, or `resume_from`.
The server accepts child-first delivery and links only active upload bindings
on this connection with matching owners and non-group, unarchived sessions.
Self-links are invalid (400); cycles and conflicting parents return 409.
This does not bypass task-context policies or their separate depth limit.

`GET /api/v1/sessions` includes `parent_session_id`, the immediate PCP session
ID or null when missing, pending or invisible. No native parent key is returned.

### Delegated assignments

A fresh worker start with `parent_native_id` reserves its own task. If the
parent has not registered yet, the same task is attached when the edge resolves.
Adding a parent hint to a pre-existing thread records lineage only.

`POST /api/v1/plugin/delegations/complete` accepts the **parent's** `native_id`,
optional `adapter`, active `run_id`, `action: "assignment_completed"`, the
worker's `child_session_id` and `task_id` from lifecycle start, a stable UUID
`completion_id`, and `completed_at` (original ISO timestamp with timezone).
Only send this for a successful assignment. End, failure and disconnect are
not completion. A successful response has `replayed: false` and `archived`
(number of delegated task/session pairs). Retry with the original ID and time:
`replayed: true` makes no changes, even after reopening. Wrong creator or
assignment returns 403; stale work or a changed placement returns 409.

An archived delegated worker can renew its lease and sync late messages.
Only a newly appended user, assistant or tool message with `provider_timestamp`
after archival restores its session and the applicable task path.

## Approval decisions

`GET /api/v1/plugin/capabilities` requires a current instance bearer token.
It returns `instance_id`, `device_id`, `approval` and the server's recommended
`release`. It accepts no question or transcript. The approval descriptor
has `id: "contextapproval"`, `contract: "decision.wait.v1"` and a boolean
`enabled`. This combines deployment availability, core compatibility, the
owner's account preference and eligibility for account-wide upload with
sync enabled. The response is private and uncached. Anonymous, browser-only,
expired and revoked credentials receive 401. The call neither starts a
writer nor reads or changes questions. Submission still checks the exact
session, task, writer, device and current policy.

The in-process pilot uses contract `decision.wait.v1`. Both APIs require
authentication. POST bodies are JSON limited to 64 KiB. Unknown fields,
duplicate option IDs, malformed expiry dates and recognized credentials are
rejected. Send only reviewed summaries and opaque evidence references.
All successful responses use HTTP 200. Errors include `code` and `error`.
A conflict (409) requires refreshing the question or reconciling the
original request. An unavailable component (503) requires local review.

Disabling Approvals under **Settings → Component Settings → Approvals** closes unanswered
questions as local, without picking any option. Prior answer delivery and
acknowledgment still require the original writer. Re-enabling the component
does not reopen those questions.

### Human review

`GET /api/v1/approvals` returns `{component, items}` for the signed-in owner.
The component descriptor includes contract, compatible core range, scopes,
availability and fallback. Disabled installations return a reason and an
empty list. The response contains active questions and up to 100 recent
closed or expired records. Each item carries a question, binding, revision,
timestamps, state, history, uncertainty, clarification and decision if present.

`GET /api/v1/approvals/:id/context` looks up the question by UUID and
returns `{id, title, session_id, message}`. The title belongs to the question.
The message contains `ordinal`, `role`, `content` and `observed_at` from
the highest recorded ordinal in that session. It is `null` if the session
has no recorded messages. Opening the link again picks up new messages,
including after a decision. The inbox and waiter never include these fields
from the transcript.

Only the signed-in owner with current access to the bound task and session
can use this endpoint. An invalid or unavailable link returns 404. A missing
sign-in returns 401. Disabling Approval returns 503. Every response uses
`Cache-Control: private, no-store`.

`POST /api/v1/approvals` requires the session cookie and CSRF header.
The server rechecks the authenticated session inside the write transaction.
Losing required group membership hides open questions and history.
Transferring a task, changing the bound thread or pausing device sync
cancels pending questions. Reversing that change requires a new request.
Supply one action per request.

| Action | Additional fields | Result |
| --- | --- | --- |
| `answer` | `id`, `revision`, `choice_id`, optional `reason` | First winning choice and decision UUID in `item` |
| `clarify` | `id`, `revision`, `text`, optional `source_revision` | Follow-up on the current or selected earlier prompt |
| `local` | `id`, `revision` | Close remote review without choosing an option |
| `preview` | `items`, 1–100 unique ID and revision pairs | `preview_id`, `expires_at`, `eligible` and `skipped` |
| `confirm` | `preview_id` and `items` equal to the ordered eligible list including each `choice_id` | `accepted` IDs and `skipped` with reasons |

A preview expires after five minutes. Confirmation consumes it once and
locks each question for a fresh eligibility check. Never add another item or
change the proposed order. Review a new preview if the list changes.

### Automatic approval

`GET /api/v1/approvals` includes `auto_approval` for eligible OIDC owners.
Send `POST /api/v1/approvals` with `action` set to `set_auto_approval`,
the last `version`, `enabled` and `threshold`. The threshold accepts
0.001 through 1 in steps of 0.001. A stale version requires a fresh read.

The policy applies to new questions and revisions. A unique highest
confidence wins when one minus that confidence is strictly below the
threshold. At 0.5, a 50% choice stays open. The board still ranks open
questions by overall uncertainty. Mark a question `manual_only` or an
option `requires_text` for an individual reply. Security and destructive
decisions always require review.

Inspect `source` set to `auto_approval` on the decision and `auto_answer`
in history. Both retain the threshold, version, confidence and uncertainty.
The usual decision claim and acknowledgment are still required.

### Waiting agent

`POST /api/v1/plugin/approvals` requires the original enrolled upload device.
Supply `action`, a stable question UUID `id`, `native_id`, `run_id`, `session_id`
and `task_id`. The server resolves the existing Codex binding and writer
lease. It never creates sessions here. Returns `{item}`.

- `create` takes an ISO `expires_at` up to 24 hours ahead, a `question` and
  `capabilities`. Declare `decision.wait.v1` and optionally `decision.clarify.v1`.
  Unsupported waiters get local review. Retry creation with identical input.
- `poll` and `cancel` take the current integer `revision`, starting at 1.
  Cancellation cannot replace an accepted answer.
- `revise` answers pending clarification with `revision`, `response` and
  the entire new `question`. A successful revision increments the counter.
  A question allows at most 32 versions.
- `consume` and then `ack` require the winning `decision_id` and `revision`.
  The adapter journals delivery before returning the choice to the caller.
  Reconcile an uncertain outcome before acting again.

A question has `title`, `where`, `why`, `how`, `context`, optional `evidence`,
`impact` (normal, security or destructive), `urgency` (normal or urgent),
2–12 `options` and optional `recommended_id`. Each option has an ID, label,
advantage, drawback and mandatory model confidence. The plugin checks
before contacting PCP and the API independently rejects invalid creates and revisions
with HTTP 400. Use finite numbers in [0, 1] totaling one within 0.001.
Legacy questions without valid estimates remain readable and rank last. See [the design](components/approval.md).

### Approval revisions and HTML uploads

Use the current integer `revision` for every update. The read-only
`revision_label` can be dotted. A branch request from a selected prompt
sets `source_revision` on the reviewer's `clarify`. The waiting agent
receives `clarification_source` with the selected `revision`, `label` and
`question`. The next `revise` creates a new snapshot. A branch from a
closed request uses `create` with both `source_id` and `source_revision`,
a fresh request ID and the same authorized task. It requires a new review.

An option's `demo` holds an immutable `asset_id`, `version` and lowercase
`sha256`. On `create` and `revise` only, a writer may attach `previews`,
an array of `{option_id, html}`. Each option may occur once. Pages must
be nonblank UTF-8, at most 16 KiB each and 40 KiB in aggregate. The full
encoded body including pins and writer details must fit the 64 KiB limit.
Each upload uses version 1 and the SHA-256 digest of the original page
bytes. To derive its UUID, hash the compact UTF-8 JSON array
`["pcp.approval.html.v1", request_id, new_revision, option_id, sha256]`
with SHA-256, take the first 16 bytes and set UUID version 8 and the RFC
variant. Use the lowercase ID and numeric target revision, starting at 1.
The server recomputes the pin and saves all pages with the question in
one transaction. Reuse an unchanged page only for the same option in the
same request. Retries must preserve all original bytes.

Only pins enter question history and plugin replies. The owner's
[approval folders](protocol-components.md#private-approval-folders) provide
the matching pages. Opening a preview never answers a question.

## Web plugin pairing

The [ChatGPT userscript](chatgpt-import.md) v1.2.0 pairs a browser directly
with the ContextShare server over HTTPS. The server currently registers
`chatgpt` with scope `chatgpt:import`. The browser cannot choose a scope,
account or destination session. See [browser permissions](security.md#browser-import-credentials).

The pairing POST paths below use the prefix `/api/v1/web-plugins`. Send bodies
as `application/json`, up to 4 KiB, with exactly the fields shown and
`provider` set to `chatgpt`. API requests reject query parameters. Responses
use `Cache-Control: private, no-store`. For local development the server
accepts HTTP only on `localhost`, `127.0.0.1` or `[::1]` when the request
host and port match the HTTP loopback origin in `PCP_APP_URL`, or the
request origin if unset. The distributed userscript uses HTTPS.

1. **Start in the browser.** Generate 32 random bytes locally. Prefix their
   64 lowercase hex digits with `pcp_cgpt_`. Compute `credential_hash` as
   the lowercase hex SHA-256 digest of that entire UTF-8 token, including
   the prefix. Send `POST /pair` with `{provider, credential_hash}`.
   No session is required. The 201 response contains `pair_id` (UUID),
   `device_code` (64 lowercase hex digits), `user_code` (three groups of
   four hex digits separated by hyphens), `verification_uri`,
   `expires_in:600` and `interval:5`. Both times are in seconds.
2. **Approve in ContextShare.** Open the relative
   `/settings/web-plugins?pair_id=<uuid>` on the same server. Keep the
   device code in the requesting browser. The user signs in through OIDC,
   checks the account and types the displayed user code. The approval
   page sends `POST /confirm` with `{provider, pair_id, user_code}` and
   `X-PCP-CSRF`. A 200 response with `{ok:true, provider}` records approval.
   The credential remains inactive until the browser claims it.
3. **Claim once.** Send `POST /poll` with `{provider, pair_id, device_code}`
   without a session. Wait the advertised interval between polls. A 202
   response returns `{status:"pending", interval}`. An early poll returns
   `429 SLOW_DOWN` with an interval increased by five seconds, up to 60.
   After approval the 200 response contains
   `{status:"paired", provider, token_id, expires_at}`.
   Use the locally generated token for
   [browser imports](#chatgpt-browser-import). It expires after 30 days.

| Result | Next step |
| --- | --- |
| `400 INVALID_CODE` | Check the code in the initiating tab. The fifth incorrect code ends the request with `429 ATTEMPTS_EXCEEDED`. |
| `409 ALREADY_CONFIRMED` | Return to the requesting browser to finish polling. |
| `403 ACCESS_DENIED` | Check the approving session and account access before starting over. |
| `404 PAIR_NOT_FOUND` | The request is missing, already consumed or has a different device code. If the success response was lost, review existing connections before pairing again. |
| `410 PAIR_EXPIRED` | Start over in the requesting browser. |
| `409 PAIR_EXISTS` or `409 CREDENTIAL_IN_USE` | Start over with a fresh browser credential. |
| `429 PAIR_LIMIT` | The server has 1,000 outstanding requests. Retry later. |

`GET /api/v1/web-plugins` requires an OIDC session. It returns
`{providers:[{id, name, scope, tokens}]}`. Each token entry includes
`id`, `name`, `created_at`, `expires_at`, `last_used_at` and `status`
(`active`, `expired` or `revoked`). A successful import updates
`last_used_at` even if every message was already recorded. That time
alone cannot establish whether a whole conversation is current.

`POST /disconnect` with `{provider}` and the import bearer token revokes
only that credential and returns `{ok:true, id, revoked:true}`. Owners
can also revoke a token by ID through the settings API below.

## ChatGPT browser import

`GET /api/v1/chatgpt-import` lists the signed-in owner's token metadata. An OIDC
session and CSRF header are required for writes. `POST /api/v1/chatgpt-import` takes
an optional name (up to 80 characters) and `expires_in` of `1h`, `24h`, `7d` or
`30d` (default). A 201 response includes the new plaintext token once.
`PATCH /api/v1/chatgpt-import` with `{token_id, revoke:true}` revokes that owner's token.
Only a digest is stored. All responses are private and uncached.

`POST /api/v1/agent/chatgpt` authenticates a browser adapter using its dedicated
import-only bearer token. A signed-in owner can submit the same JSON through
`POST /api/v1/chatgpt-import/history` with an OIDC session and CSRF header. This
second path needs no import token. Both endpoints determine the owner from
the authenticated request and reject supplied account, task or session IDs.

Before sending a long conversation, the signed-in history form can check
where new messages belong. Send only `conversation_id` and `check_message_ids`
to the history endpoint. The latter holds 1–64 distinct message UUIDs.
The response `{ok:true, matched:[…]}` gives the zero-based positions of
live, unchanged messages in the same owner's private conversation. This
check creates no session and returns no stored IDs or message text.
Imports recheck each ordering hint before using it. The browser adapter's
bearer credential cannot perform this lookup.

Send a UUID `conversation_id` and 1–20 `messages` in chronological order.
Use at most 500 KiB of UTF-8 JSON per request. Omit unavailable fields.
The optional conversation fields are listed below.

| Field | Meaning |
| --- | --- |
| `title` | Displayed conversation name, up to 200 characters. |
| `project_label` | Displayed folder name, up to 256 characters. Supply `project_label_unavailable: true` instead if a folder name is unreadable. Omit both outside a folder. |
| `project_id` | ChatGPT folder identifier formed from `g-p-` followed by 32 hexadecimal digits or a UUID. Omit any URL slug. |
| `source_url` | Only `https://chatgpt.com/c/<conversation_id>` with the matching lowercase UUID is accepted. The owner’s resume link is derived from the private mapping. |
| `created_at`, `updated_at` | Source instants in ISO 8601 format with a time zone. |
| `active_leaf_id` | UUID of the selected branch tip. If supplied, both routes require that message in the same batch or return 400. |
| `following_message_ids` | An ordered list of 1–20 distinct UUIDs for turns following this chunk. Omit IDs in `messages`. These IDs are optional ordering hints and do not count as imported messages. |

Every message needs a UUID `id`, `role` (`user`, `assistant` or `tool`) and
nonempty text `content`. Keep each turn intact. Its text, JSON escapes,
metadata and the batch header must fit together in 500 KiB. A tool result also needs
`tool_call_id` or `tool_name`. Supply a UUID `parent_id` to preserve a branch,
`model` for the recorded model (up to 128 characters), and `provider_timestamp`
for a known source instant. Missing model names and provider times stay unset.

`tool_calls` accepts up to 64 observed activities per message. Each has a
`name` (1–100 characters), optional stable `id` (1–128 characters), optional
`state` (`running`, `complete`, `failed`, `cancelled` or `unknown`), and optional
`start_ms`, `end_ms` and `duration_ms`. Keep the original order when IDs are
unavailable. Exclude arguments, credentials and raw API payloads. Report a
tool result in a separate `tool` message without counting its call twice.

Both routes match repeated calls by ID. If either copy lacks an ID,
the importer can match the same position and tool name. The following
names are equivalent for both calls and tool results.

| Observed name | Equivalent name |
| --- | --- |
| `web_search` | `web.search` |
| `image_generation` | `image_gen` |
| `python` | `code_interpreter` |

An alias can supply missing details while preserving the first name.
Distinct call IDs stay separate. Reusing a call ID for another tool
or changing the call ID of an existing result returns `409 MESSAGE_CONFLICT`
and rolls back the batch. Sharing a Stats category does not make tools
equivalent.

Optional message measurements include `duration_ms` and a `usage` object
with one or more of `input_tokens`, `output_tokens`, `cached_tokens`,
`reasoning_tokens` and `total_tokens`. Send only measured counters, each a
nonnegative integer up to 2,147,483,647. Cached and reasoning counts are
subsets of input and output respectively. Total equals input plus output
when all three are present. Timestamps range from 2000-01-01 to 2100-01-01 UTC.
Tool instants use integer Unix milliseconds. Durations range from 0 to
2,678,400,000 milliseconds and must agree with any supplied interval.
When Stats is disabled the importer retains tool identities and outcomes
and omits timing measurements and token counts.

The first import creates a private `chatgpt-web` session paired to a new
task. A matching explicit folder mapping takes precedence. Other named
folders get a private parent with the displayed name. Missing names use
`chat-gpt-web`. Later batches preserve manual titles and assignments.

The reply is `{ok:true, session_id, accepted}`. Only new messages count as
accepted. Retries across tabs, authentication methods and replacement tokens
can fill in missing details. Existing message positions, owner edits and
deletions survive. A changed role or text for an existing ID returns 409 and
rolls back the whole batch. Revoked or expired import credentials return 401.

The userscript requests a delivery receipt with
`X-ContextShare-ChatGPT-Receipt: 1`. This adds `receipt` with the submitted
`conversation_id`, ordered `message_ids` and `active_leaf_id` (null when
omitted). A protected edit, removed message or superseded branch returns
a null receipt. No other branch ID is returned. The script checks every
field and the destination session before marking a chat or advancing its queue.

A new turn or an unchanged, live replay can set the branch tip. A receipt
for an edited, removed or compacted turn cannot select it again. An older
`updated_at` cannot move the tip back. Split uploads send `active_leaf_id`
only in the chunk containing that turn.

For each run of new turns, the server checks the next already recorded
message in the batch, then the optional following IDs. A match requires
a live ChatGPT message with its original role, text and identity in the
same owner's conversation. The server records only the matched local
ordinal in the new rows' `source_json.chatgpt_before_ordinal`. Dashboard
shows the new turns before that message while review cursors, message
numbers and Stats keep append order. If no match survives, Dashboard
uses append order. A retry leaves existing rows' ordering hints intact.

Successful browser imports advertise support with the response header
`X-ContextShare-ChatGPT-Order: following_message_ids`. The userscript
uses the first following ID acknowledged with this header when earlier
turns appear late. It waits for confirmation before sending later turns.
With an older server it omits the optional field.
See [browser setup](chatgpt-import.md) for installation and scope.
