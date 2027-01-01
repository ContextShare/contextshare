# Component and personal profile APIs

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

With both capabilities above and `stats_detail_version: 1`, a tool can
include `detail` with a recognized `name`, an optional `commands` array
of up to six distinct approved labels and, for web actions only, up to four
distinct public HTTP(S) `sources` of at most 300 characters. The client
strips fragments and queries and rejects embedded credentials, ports,
private addresses and sensitive paths. The server independently verifies
the vocabulary and URL form. A restored operation can lack a former source.
The original detail survives and a conflicting name or list is rejected.

Two more model actions require explicit start and end times.
`response_elapsed` may include the exact counters for one response.
`tool_to_response` measures the interval between a returned tool result
and the next recorded response signal, with no usage. It requires the
matched snapshot for the returned call and an uninterrupted same-turn
sequence. It does not establish provider latency. The dashboard counts
overlap once. Callers without the detail capability omit both actions.

## Task prompts and conditional rules

`GET /api/v1/rules/tasks` lists tasks with a current positive rule
decision, with the owner's task IDs, titles, completion flags and nearest
visible parent IDs. Add `?all=1` to choose a new target or
`?include_task_id=...` for a direct link to one additional eligible task.
Add `?task_id=...` for the
[assembled task prompt](components/rules.md) with source revisions.
A disabled sharing policy or invalid ancestry returns no prompt text.
Unknown and foreign tasks both return 404.

Use `?project_id=...` alone to list the owner’s linked tasks for a
project. The response contains `projectId` and `tasks` with `id`, `title`
and `completed`. The nearest links, sharing boundary and project
restriction apply. A launch hint alone cannot add a task. The selector
confers no access. Opening the prompt rechecks the task and project.

The owner settings use `GET` and `PUT /api/v1/tasks/:id/brief` and
`GET` and `PUT /api/v1/tasks/:id/context-policy`. They require current
personal account access and CSRF on writes independently of the preview
switch. The brief editor sees the owner's latest publication and only
citations still visible on this task. Compare against that revision on
save. The new revision advances the task-wide sequence, so it can skip
numbers following an ownership change. An inherited sharing policy has
revision zero. The list of connections reflects eligible owner uploads.
A policy belonging to another account cannot be edited or used to preview
the prompt.

`GET /api/v1/tasks/:id/brief?history=1` returns up to five publications
for that owner, newest first. Each item includes `revision`, `published_at`
and `body`. The response contains the current `revision`, these `items`
and an exclusive `next` cursor for `before`. A null cursor ends the list.
A recovery session receives `read_only: true`. To restore a publication,
submit its reviewed body and the current revision with the normal PUT.
The service rechecks source access and appends a publication.

`POST /api/v1/rules/preview` checks browser authorization, CSRF and the
Conditional Rules switch. It accepts `paths` (null or a subset of the four
example paths displayed on `/rules`) and `maxBytes` (integer 0–512). The
response explains matches, skips, conflicts and required instructions. A
blocked preview returns no combined text. No user rules or files are read.

## Search

Settings → Search uses `GET /api/v1/search/status` to report visible and indexed sessions and
messages, ready sessions, sample limits and check time. An unavailable
index returns null counters. `POST /api/v1/search/quick` takes `{q}`,
a trimmed 1–500 character query, and returns up to five authorized titles
plus the sample limit flag. Both require Search to be enabled. The POST
requires UI CSRF for cookie callers. See [Scoped search](scoped-search.md).

With the index service configured, a signed-in OIDC administrator also
receives `operations` for the PCP index. It reports health, assigned and
unassigned shards, storage, document counts, deletions and cumulative
indexing and search activity. Unavailable readings are null. These
diagnostics have a wider scope than the visible-session counters.

## Personal profile

`GET /profile` requires web UI authentication. It returns `account_url` for
Casdoor settings and `stats` with `sessions` and `archived`. Total sessions
include archived ones. Counts are personal even for admins and exclude
group sessions. Personal counts remain available with Stats disabled.
Break-glass login returns two nulls. Personal statistics also report registration
and last sign-in times, message counts, projects, tasks, completed tasks,
devices and logical storage bytes by category. Counts cover owned records.
Storage excludes database overhead and unrelated accounts.

### Security settings

OIDC browser sessions use the usual CSRF header for changes. Sensitive
responses cannot be cached. Personal recovery sessions cannot manage these
security settings.

- `GET /profile/devices` lists browser sessions. `POST /profile/devices`
  takes `current_device_id` with action `renew` or `revoke`. Revocation also
  requires the target `device_id`. Renewal respects the chosen inactivity
  window and the 30-day limit from authentication.
- `GET /profile/recovery` reports availability, expiry and revision.
  `POST /profile/recovery` accepts `generate` with the active revision or
  null, a 64-digit hexadecimal contribution, and 1, 7, 14 or 30 days.
  The token appears once. Use `revoke` with the matching revision to retire it.
  Management requires an OIDC sign-in within ten minutes.
  The same-origin `POST /auth/recovery` route outside the API prefix
  exchanges a valid token once for a fixed one-hour browser session.
- `GET /profile/provider` shows the issuer to members. Administrators
  also see the client ID, group rules, callback URL, revision and management
  status. `POST /profile/provider` stages `revision`, `clientId`, optional
  `clientSecret`, `requiredGroup` and `adminGroup`. A new client ID requires a
  secret. Alternatively send `revision` and `reset: true`. A fresh administrator
  sign-in and the same browser are required. Follow the returned authorization
  URL. Only the verified callback can apply a change.

### Unassigned sessions

`GET /projects/assignments` returns visible unassigned recordings with
evidence, suggested project IDs and revisions. `POST /projects/assignments`
takes `suggested` and up to 500 distinct `assignments` containing `id`,
`project_id` and `revision`. The server checks access, evidence, existing
links and protection flags again in a serializable transaction.

## File explorer

`GET /api/v1/artifacts` requires a signed-in browser, the Artifacts
switch and access to each listed session. It returns a read-only page
of 20 files and up to 12 session folders. Set `page` and `folder_page`
independently. Both start at 1 and clamp to the final page. Set `session`
to a session ID, `q` to a literal filename or session title substring
(up to 160 characters) and `order` to `recent`, `name` or `size`. Invalid or
repeated parameters return 400. A disabled component returns 403.

`selected_folder` returns the currently authorized session folder or
null independently of the folder page and filename filter. The underlying
session attachment APIs retain their access checks with the explorer
disabled.

`total` counts filtered files. `sessions`, `references`, `bytes` and
`objects` count all visible attachment sessions, references, logical
bytes and distinct hashes before filtering. Each file includes an
attachment ID, source session, message ID and ordinal, content hash,
MIME type, size and creation date. Fetch bytes through the existing
`GET /api/v1/attachments/:id/content` session access check.

The attachment, task and folder listings return only `configured` and
`mounted` under `storage`. Settings uses `GET /api/v1/artifacts/storage`
for separate `task` and `attachments` maps with container paths. Only
signed-in OIDC administrators receive configured host directories or
filesystem capacity. Unknown fields return null. The endpoint accepts
no parameters and checks personal Artifacts access again after probing
the two directories. Responses are private and uncached.

## Personal Stats

`GET /api/v1/stats/forest` requires the same personal browser access
as the comparison report and accepts no query parameters. The response
is `{tasks, references}` or `{disabled: true}`. The task set includes
completed tasks across all dates. Each task has `id`, `title`, visible
`parent_id` or null, `completed`, `updated_at`, visible `projects` and a
direct `session_count`. The site admin view includes unowned board tasks
marked `legacy: true` unless another account owns a linked session. Their
presence grants no context access. Tasks owned by a different account
remain outside this report. Only the owner’s active personal sessions count.

For site admins only, a zero count also returns `binding` with the total
`direct` bindings and overlapping `unowned`, `archived` and `group` counts.
`key_elsewhere` is true only when no session is directly bound and an
exact task source key matches a session bound to another task. This hint
includes no source key or destination ID. It cannot prove a duplicate.

`POST /api/v1/stats/forest/:id/bindings` requires an active admin browser
session, CSRF and enabled Stats. Send `action: preview` and an optional
`query` for a title substring or exact session ID. A directly bound task
returns excluded recordings. An empty one suggests matches and unattached
sessions. The response includes up to 50 candidates with session ID,
title, provider, message count, mirror and source hints, current task,
revision and available action. Use `more` to prompt a narrower search.

To apply one choice, send the offered `action` (`claim`, `restore` or
`move`), `confirmed: true`, `session_id`, nullable `source_id` and
`revision`. Refresh the preview after a conflict. Successful responses
return `success: true`. Changes are audited. See [security](security.md).

Each task also includes `round_count` and `health`. PCP counts round
records with valid message anchors in the task’s own unlocked, visible
sessions. Missing counts are null. A fresh working report takes priority.
Otherwise the latest such session supplies its most recent unambiguous
anchored round outcome, then an expired open presence report if available.
Values are `working`, `turn_complete`, `interrupted`, `failed`, `stale` or
`unmeasured`. Completion, review and assignment remain independent.
The response excludes message IDs, event payloads and presence identities.

References have `from`, `to`, `type` and optional revision (null when
unavailable). An `inherited_brief` points from an eligible ancestor to a
descendant. A numeric revision identifies a publication. A null revision
identifies a task description with no publication. A `source_session` records a valid historical
continuation across two tasks. A `linked_session` records an undirected
session relationship between visible tasks. A link grants no access and
cannot establish that a model read a brief. The API omits the bodies,
session IDs and connection grants. See the [Stats guide](components/stats.md).

`GET /api/v1/stats?days=30` requires a signed-in personal browser session.
All parameters are optional. `days` accepts 7, 30 (default) or 90.
`page` starts at 1 and is clamped to the last page. `limit` accepts
10 (default), 25 or 50. Sort by `recent` (default), `title`, `timed`,
`waiting`, `input`, `context`, `tokens`, `failures`, `retries` or `tools` using `sort`.
Set `order` to `asc` or `desc` (default). Unmeasured values sort last.
For `sort=input`, sessions without input counts are ordered by decreasing
response bytes, total tokens and latest activity. The final tiebreaker is
the session ID. Invalid, unknown or repeated parameters
return 400. Responses are private and non-cacheable. Disabled Stats
returns `{disabled: true}`.

For `sort=input` (reported input tokens) and `sort=context` (windowed
remote bytes), `measured=1` removes sessions missing that value before
pagination. The response includes `compared` and `measured` in this mode.
Recorded zeros remain eligible. The overall totals still cover every
eligible active session.

The response includes the selected parameters, `total`, `has_more`,
a `sessions` page and full-cohort `actions`, `summary` and `trend`.
Only the reader’s own active personal sessions qualify. Archived and
group sessions are excluded. Linked identities and administrator grants
do not expand the set. The later of creation and last message determines
activity. All valid events from each selected session contribute to its
totals. `summary.coverage` counts sessions reporting each measurement.
`summary.paired` restricts the wait ratio to sessions reporting both times.

`summary.partial` and each session's `partial` count usage events with
incomplete counters. `missing_total` counts events without either a
reported total or a complete input and output pair. `total_without_pair`,
`input_without_output`, `output_without_input`, `cached_without_input`
and `reasoning_without_output` count events with the named omissions.
An event can contribute to multiple counts. A reported zero is present.
Subset totals can cover different events from their parent counters.

`trend` groups dated usage by the session’s current visible project on
UTC calendar dates from `start_day` through `end_day`, including today.
Use the event end time or its start if no end was recorded. Exclude
undated and future samples. Each project has `id`, `name` and sparse
`days` containing `{day, usage}`. Unknown and archived project assignments
share the null ID. Missing days have no point.

Each session includes `id`, `title`, `project_name`, `last_active`, `elapsed_ms`, `timed_ms`,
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

## Private conditional rules

The library at `/api/v1/rules/library` requires the current personal
OIDC session, enabled component, group membership and a matching owner.
Every POST and PUT also requires the session CSRF header. Responses are
private and uncached. Unowned project metadata is admin-only. Even an
administrator cannot read another owner's rule bodies.

- GET with optional `task_id` lists available projects and applicable
  bindings. `global` is the owner's private `pcp:global` scope. Add
  `project_id` and `rule_id` to read history. Pass `before` and a
  `limit` up to 64 for older revisions.
- GET with `grouping=1` lists the current configuration, eligible
  publications and parent tasks. PUT with `action: "setGrouping"` replaces
  this owner's versioned mapping. See [the contract](components/rules.md#configure-grouping-through-the-library).
- GET with `activity=export&project_id=...` returns Markdown for the
  selected scope. Supply `task_id` or `defaults=1` to narrow it, or
  `rule_id` and optional `revision` for one rule. Each rule includes
  trigger counts and the distinct task and session pairs that applied it.
- GET with `activity=summary&project_id=...` returns up to 50 published
  rule summaries, triggers, actions, confirmed reads, byte counts and votes.
  Select `sort=reads|applies|recent|useful|cost`. Use the returned `next`
  as `offset`. Add `defaults=1` for new tasks or `task_id` for a linked task.
  `activity=history` requires the project and rule IDs and optionally the
  task. Pass `next` as `before` for the next 20 events. The summary accepts
  a page `limit` of 10, 25 or 50.
- GET with `activity=sessions` accepts a literal `q` and an `offset` and lists
  up to 30 eligible owner sessions. `activity=session` requires `task_id` and
  `session_id`. Optional filters are `project_id`, `scope=global|project|task`
  and `filter=offers|checks|reads|reports`. Pass the returned `next` as
  `before` for the next 50 events. The event filter and cursor apply only
  to the timeline. `current` shows the exact active revisions and task scope.
- POST takes `projectId`, nullable `taskId` and `paths`. An empty array
  previews rules without path filters. Null leaves path filters unresolved.
  Supply up to 256 concrete files to preview matches. The response contains
  the text, byte count, revision and match details, digest and any issues.
- PUT supports `bind` and `unbind` for private task links, `save` for
  drafts, and `publish` or `retire` for reviewed decisions. Send the
  last revision and a rationale. New drafts start with a null ID and base
  revision zero. A save needs a summary in `title` (1 to 100 characters),
  a nonblank `condition` (1 to 1,000 characters), a Markdown action in
  `text` and a single-line `changeScope` (1 to 300 characters). Older
  clients that omit the scope keep the previous value or receive a
  description derived from the binding and file filters.
  The owner can use `approveOverride` with the current key, rule ID, revision,
  project, task, session ID, opposite choice, rationale and duration in
  minutes (1 to 1,440). Use `revokeOverride` with the matching override ID
  to end it early. A stale change returns 409. A draft can contain 64 KiB of
  UTF-8 text and up to 16 exact or recursive directory conditions.
  Use `projectId: "pcp:global"` and `taskId: null` for account additions.
- PUT with `action: "copy"` accepts `projectId`, nullable `taskId`,
  `destinationProjectId`, `rules` (1 to 50 distinct `{id,revision}` pairs)
  and a boolean `acknowledgeTaskScope`. Task-specific sources require
  explicit acknowledgement. The server resolves both libraries under the
  signed-in owner, checks published revisions and creates project drafts
  in one transaction. The response includes `copied` and `skipped`.
  A renamed equivalent rule counts as a duplicate. Task associations,
  exceptions, usage and source history stay with the originals.

Agent delivery defaults to off. For one account set `PCP_RULES_DELIVERY`
to `owner-sha256:` followed by the lowercase SHA-256 digest of the account’s
exact UTF-8 user ID. A value of `true` enables the feature for every
eligible account on the server. All other values disable it. The catalog
returns only the signed-in account’s effective boolean. This switch grants
no permissions. An active context grant can resolve only the owner's
global conditions and conditions on the task’s authorized projects. An active plugin writer
records a decision with `POST /api/v1/plugin/rules`. Refresh L1 to receive
selected bodies. Repeat `path` on the
context manifest GET for conditional matches. The server rechecks current
task ownership, project identity, sharing scope and component preferences.
The digest and ordered references are recorded without prompt bodies.

The writer supplies `session_id`, `task_id`, `run_id` and the L1 candidate
`key`. Send boolean `applies` with a short `evidence` observation to record
a session check for an offered, path-eligible rule. An older decision without
evidence remains a decision only. Before receiving inherited actions, a
new session checks the conditions itself. Conflicts require owner review. After refreshing L1 and acknowledging
the included rule, send the same binding and key with `receipt`, boolean
`applied` and `evidence` describing the outcome. Each note is limited to
500 characters. A new rule revision or changed task invalidates a stale key.
The server rejects another writer's receipt and contradictory retries.
No application report is inferred from reads or helpfulness votes.

## Private task files and session health

[Task files](components/artifacts.md) use `GET /api/v1/artifacts/tasks`
for paged folders. Only owned tasks with visible message attachments
appear in the results and total. GET or POST on `/api/v1/artifacts/tasks/:task`
lists or creates private files even on tasks without attachments.
GET or PATCH `/api/v1/artifacts/tasks/:task/:file`
to read or update an individual file. Saves use a version check. Read
`?history=1` for a page of revisions and `?version=N` for one revision.
A [pinned preview](components/artifacts.md#preview-a-design) adds
`&sha256=HEX` to the version. A digest mismatch returns 404. An optional
`&approval_id=UUID` requires that exact pin on a question visible to the
owner in the same project and task. HTML is UTF-8 source in JSON.
PATCH with `{version,restore_version}` to append a verified copy. Append
`?download=1` for a download. The read-only attachment route
`GET /api/v1/artifacts/tasks/:task/attachments/:id` rechecks private
session and task ownership. No device file API is exposed.

[Session outcomes](session-health.md) use GET and PUT on
`/api/v1/sessions/:id/health`, with a revision required for owner changes.
The read-only batch route `/api/v1/sessions/health` accepts up to 50 IDs.

## Private approval folders

`GET /api/v1/artifacts/approvals?approval_folder=all` lists 20 private
folders per page. Supply a positive `page` and optionally one `project_id`
or `task_id`. A single `approval_folder=UUID` returns metadata and file
pins for that request. Use the exact task, file, version, digest and
`approval_id` on the pinned read. A fresh owner and scope check guards
both calls. The folder’s project comes from the session or, for a session
with no project, from an explicit primary or sole task project at first
upload. A task-derived project must remain active and linked, with the
original ownership status. An administrator can use an unowned legacy
project on their own task. An agent credential grants no folder access.

For an eligible task-only folder, the response includes
`folder.pin_project` with `id` and `name`. The original owner can confirm
that project by sending `POST` to the single-folder URL with the current
CSRF header and `{"project_id":"<shown ID>","confirm":true}`. This returns
the same folder with its linked project. Retrying the same link is safe.
A stale candidate returns 409. Inaccessible folders return 404. The
request cannot move a linked folder or update the question.
The [upload contract](protocol-connections.md#approval-revisions-and-html-uploads)
is restricted to the original active approval writer.

## Context receipts

Send `POST /api/v1/plugin/context-feedback` with the plugin authorization
and a JSON object containing `task_id`, `session_id`, `run_id` and the
`receipt` UUID returned as `X-PCP-Retrieval`. Choose one operation.

- Confirm with `method` set to `hook` or `read` and the booleans
  `definition`, `history` and `rules`. A hook reports the sections rendered
  into the prompt. An explicit read returns the full requested response.
  The server limits inclusion to sections it actually sent.
- Rate a confirmed response with `feedback` set to `useful` or
  `not_useful`. Supply `rule_key` to rate only that selected rule. A pending,
  omitted or skipped candidate cannot receive a vote.

The server requires the original active writer and rechecks the task
scope. Success returns `{"ok":true}`. Repeated votes have one effect.
A retry must confirm the same method and included sections. Conflicting
reports, absent receipts and ratings for unconfirmed or empty prompt
deliveries return 409.
A context grant cannot confirm or rate a response. Omit all other fields.

## Context use and task bridges

`GET /api/v1/stats/context-usage` shows a personal account overview or
one `session_id` or `task_id`. The optional `days` filter accepts 1 to 365
and defaults to 30. Core records retrieval bytes, source breadth, levels,
operations and shares. A low-evidence session can remain unmeasured.
Warnings are advisory and leave all discovery routes available.

Add `session_page=1` for receiving sessions ranked by bytes or
`retrieval_page=1` with a single `session_id` for the latest requests.
Both use five rows per page. The `retrieval` totals report coverage,
confirmed responses, rendered prompts, separate section byte counts and
explicit ratings. Missing instrumentation leaves the relevant values null.

`bytes` counts returned UTF-8 JSON, including validation responses.
`l1` reports history deliveries, Rules-only changes and unchanged checks.
`full_bytes` is the equivalent L1 traffic without validators.
`history_saved_bytes` and `rules_saved_bytes` split the difference.
`content_reads`, `content_bytes` and `external_content_bytes` cover
substantive detail and transcript text. Overlapping task and session
references count once toward the external total. `legacy_requests`
reports earlier records without the full breakdown.

`GET /api/v1/task-bridges` returns the signed-in owner's tasks, approval
availability and bridge states. `POST /api/v1/task-bridges` requires that
owner's session and CSRF header. A request supplies `action=request`,
a fresh UUID `id`, `reader_task_id` and `source_task_id`. To decide or
withdraw, send `approve`, `deny` or `revoke` as the action with the ID
and current revision. Refresh after a 409. Each approval adds a single
directed L2 shortcut. Revoking removes that shortcut. Shared project
discovery and known-ID lookup are independently available. No decision
grants a write, changes parentage or exposes another owner's records.

## Site administration

Site administrators can read `GET /api/v1/admin/settings` for shared preferences,
the current revision and a read-only summary of deployment policy. No deployment
secrets are returned. To change one group, send `PUT /api/v1/admin/settings`
with that revision and either both six-digit hex colors (primary, secondary)
or the complete set of integer intervals in seconds. The default inactivity
cutoff is 30 (20–300), live refresh 5 (2–10), approvals 8 (5–120), bell
60 (15–600) and connections 15 (5–120). Field names are cutoffSeconds,
refreshSeconds, approvalsSeconds, bellSeconds and connectionsSeconds.
Browser writes require CSRF protection. A stale revision returns 409.
Successful changes and their audit event commit together.

## Task widgets and history

Task detail loads widgets on expansion and only for enabled components.

The private, uncached `GET /api/v1/tasks/:id` response includes
`viewer_is_owner`. It is true only for the task owner's personal browser
session. The task page and drawer use it to offer links such as **View task
files** when that component is enabled. The link does not preload filenames
or grant access. Artifacts checks the signed-in owner on each request.

* `GET /api/v1/tasks/:id/approvals?page=1` returns the owner's visible
  requests and decisions in pages of five.
* `GET /api/v1/search/task-index?task_id=…&page=1` reports visible session
  coverage in **Settings → Health & diagnostics**. The task links to
  `/settings?task_id=…#diagnostics`. Missing OpenSearch data leaves the
  count unknown.
* Rules reuse the task-bound rules library with unknown changed paths.
  Conditional matches require a file selection in the full preview.
* `GET /api/v1/tasks/:id/versions?field=description` returns five actual
  description edits. Pass the next cursor as `before` for older changes.
* `GET /api/v1/sessions/:id/events?page=1` returns ten operation summaries,
  newest first, with a hasMore flag. Omitting page preserves the full log.

## Chronological task branches

Open `/projects?sort=started&dir=asc` or select **First activity**.
The board keeps parents above their children. Each branch starts at the earliest visible task creation,
session creation or message time in that branch. Imported messages use their provider timestamp when
available and observation time otherwise. Completed children stay in date order. Fully completed trees
remain in the archive. The ordinary Projects view still opens with the latest activity first.
