# ContextShare data model

## Overview

ContextShare stores application data in PostgreSQL, including Neon and
self-hosted installations. The [migration guide](migrations.md) covers
installation and upgrades. The [API reference](protocol.md) describes
how callers can read and change these records.

## Context delivery and measurement

A `context_history_snapshots` row belongs to one grant and source. Its
`rows_json` holds frozen messages or an index of row identities for large
transcripts. Grant deletion removes both formats. An index stores the
message ID, ordinal, role and row version. Reading a changed indexed row
requires a fresh snapshot.

The core event ledger stores `context.usage` measurements. Version 2 adds
L1 response sizes, equivalent sizes without validators and the union of
external content bytes. Text, search terms and credentials stay out of
these measurements. Stats summarizes them without a component data store.

Version 3 separates UTF-8 text sizes for definitions, history and selected
rules. `context_retrievals` binds an event to the original user, device,
session, task, run, scope and optional rule digest. A unique receipt
correlates the response with the first successful acknowledgement. The
private record stores inclusion flags, method, receipt time and an optional
rating. `context_rule_feedback` stores a separate vote per event and
candidate key. Deleting the underlying event removes both records.
The public event details never contain receipts, rule keys or run IDs.

## Design principles

- Recording tokens append messages within their session. Authorized human
  corrections have separate audited routes.
- Browser sessions, plugin connections and recording sessions have
  separate credentials, identifiers and expiry rules.
- Owners, linked identities, roles and resource-specific permissions
  determine visibility. Linking a project does not grant session access.
- Archiving and revocation preserve history where appropriate. Some
  operations remove rows, including logout and redemption of a
  single-use credential.

## Tables

### app_instance

Initialization creates the `instance_1` row. It can be absent before
setup, including when an OIDC administrator has already signed in.

| Column | Type | Description |
| --- | --- | --- |
| `id` | TEXT | Primary key `instance_1` |
| `created_at` | TIMESTAMPTZ | Instance creation time |
| `initialized_at` | TIMESTAMPTZ | First completed setup |
| `version` | TEXT | Application version recorded at initialization or deployment |

Use `schema_migrations` to check which schema changes have run.
The [first administrator marker](#service_diagnostics) separately
controls access to initial setup.

### ui_auth

The optional `ui_1` row stores the deployment-wide administrator
credential. Its use requires `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.

| Column | Type | Description |
| --- | --- | --- |
| `id` | TEXT | Primary key `ui_1` |
| `token_hash`, `salt` | TEXT | Salted scrypt hash and random salt |
| `source` | TEXT | Credential source, one of `env`, `user` or `deploy` |
| `created_at`, `updated_at` | TIMESTAMPTZ | Creation and most recent credential update |
| `last_used_at` | TIMESTAMPTZ | Last successful token authentication, initially null |

Deployment initialization reconciles `PCP_ADMIN_TOKEN` first. Without
that variable, a token saved through Settings persists. Otherwise each
deployment initialization generates a new credential and prints it once.
Fallback setup can also return a newly generated token once. Protect
those logs and follow [administrator recovery](deployment-vercel-neon.md#admin-token-recovery).
A personal recovery token belongs to a separate account record.

### topics

Human-managed topics/categories for organizing sessions.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `topic_<timestamp>_<id>` |
| `title` | TEXT | Human-readable title |
| `description` | TEXT | Optional description |
| `archived` | BOOLEAN | Soft delete flag |
| `created_at` | TIMESTAMPTZ | Creation time |
| `updated_at` | TIMESTAMPTZ | Last update time |

**Constraints**:
- Primary key: `id`
- Unique: `title` (where `archived = false`)
- Index: `archived`

**AI access**: AI tokens CANNOT create, rename, delete, or archive topics.

### sessions

AI recording sessions, optionally within a topic.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `ses_<timestamp>_<id>` |
| `topic_id` | TEXT | Parent topic (foreign key, **nullable**: NULL = uncategorized) |
| `title` | TEXT | Session title (may be suggested by AI) |
| `mode` | TEXT | Recording mode the agent is told to honor: `wild` (default) or `exact` |
| `public` | BOOLEAN | When true, a read-only view is available without the admin token |
| `archived` | BOOLEAN | Soft delete flag |
| `created_at` | TIMESTAMPTZ | Creation time |
| `updated_at` | TIMESTAMPTZ | Last update time |
| `last_message_at` | TIMESTAMPTZ | Last message timestamp |
| `owner_user_id` | TEXT | Owning Casdoor user (`users.id`, nullable, `ON DELETE SET NULL`); NULL = unowned (admin-only) |
| `principal` | TEXT | Platform identity the session belongs to, e.g. `telegram:100000001` (nullable) |
| `class` | TEXT | `trusted` \| `unattributed` (default) \| `group` (admin-only, never claimable) |
| `project_id` | TEXT | Project this session belongs to (`projects.id`, nullable, `ON DELETE SET NULL`) |
| `context_title` | TEXT | Per-task context title within the project (nullable) |
| `context_summary` | TEXT | Per-task context summary (nullable) |
| `sync_clock_json` | JSONB | Per-field `{ at, device }` clocks of the sync conflict policy (default `{}`) |

**Constraints**:
- Primary key: `id`
- Foreign key: `topic_id → topics.id` (nullable)
- Foreign key: `owner_user_id → users.id` (nullable)
- Index: `owner_user_id`, `principal`
- Index: `topic_id`
- Index: `archived`

**Uncategorized**: a session may have no topic (`topic_id` NULL). The UI groups
these under "Uncategorized". Title uniqueness is scoped to the group — sessions
under the same topic, or all topic-less sessions.

**Public sharing**: when `public` is true, anyone can read the session and its
messages via `GET /api/v1/public/sessions/:id` and the `/s/:id` page, without the
admin UI token. Private (default) sessions return 404 from that endpoint so their
existence is not leaked. Tokens are never exposed on the public surface.

**Recording mode**: `wild` (default) tells the agent it may redact secrets it
judges unsafe; `exact` tells it to record verbatim (including credentials) for
faithful task migration. The mode is surfaced to the agent in the protocol
descriptor (`recording_mode` + `recording_guidance`) and the generated
instruction. It is guidance to the agent, not a server-side filter.

**AI access**: AI can only view/append to sessions for which it has a valid token.

### projects, project_aliases, project_workspaces

Migration 013 separates a [project's identity](projects.md) from its
checkout locations.

- `projects` stores the `prj_` identifier, unique lowercase `canonical_key`
  (`git:<host/owner/repo>` or `name:<basename>`), `display_name`,
  `description`, normalized `git_remotes_json`, nullable `owner_user_id`,
  `sync_clock_json`, `archived` and timestamps.
- `project_aliases` maps a unique `alias_key` to one `project_id` with
  `source` and `created_at`. Before a human curates the remote list,
  Git keys and aliases can contribute inferred remotes. Afterward the
  saved remote list alone determines active Git matches. The canonical
  identity and aliases remain available for direct lookup.
- `project_workspaces` stores a `pws_` identifier, `project_id`,
  `device_id`, `device_kind`, optional `device_label`, normalized absolute
  `directory`, optional `default_branch`, `last_seen_at`,
  `sync_clock_json` and timestamps. The unique key is
  `(project_id, device_id, directory)`. An index on `(device_id, directory)`
  supports lookups. A machine may have multiple checkouts of the same
  project and different projects may use overlapping paths.

For a [complete edit](protocol.md#edit-a-project-definition), the server
locks the project and checks a revision derived from identity, owner,
archive state, editable fields, project clocks, aliases and checkout
definitions. Heartbeats do not invalidate the revision. Removing a
checkout deletes its row. Changes to the remote or workspace list mark
the corresponding clock with `device: "web"`. A scoped client can refresh
a reviewed checkout's presence without changing its metadata.

`sessions.project_id` is a nullable reference to one project. Task links
in `task_projects` can supply more than one candidate. The
[assignment review](protocol.md#review-unassigned-sessions) uses a
separate per-row revision and checks ownership, competing evidence and
pending approvals. A successful assignment updates the project reference,
its field clock and the session timestamp, and records
`session.project_assigned`. It leaves the owner and task binding intact.

### sync_conflicts, merge_tasks

`sync_conflicts`: the losing version of a reviewable field when two machines
edited it concurrently: `entity_type` (`session` \| `project`), `entity_id`,
`field`, `reason` (`concurrent_edit` \| `stale_write` \| `timestamp_tie` \|
`clock_skew`), `kept_value_json` / `kept_at` / `kept_device`,
`lost_value_json` / `lost_at` / `lost_device`, `status` (`open` \| `resolved`
\| `dismissed`), `resolved_at`, `resolved_by`.

`merge_tasks`: pending "AI merge suggestion" requests: `conflict_id`, entity,
`field`, `versions_json` (both versions), `instructions`, `status` (`pending`
\| `completed` \| `cancelled`), `requested_by`, `result_value_json`,
`completed_by`, timestamps. PCP stores them; an agent resolves them.

`messages.external_message_id` (nullable, unique per session when set) is the
plugin's message id used by the append-only multi-machine merge.

### users

Each provider account has a unique `(oidc_issuer, oidc_sub)` pair.

| Column | Type | Description |
| --- | --- | --- |
| `id` | TEXT | `usr_<timestamp>_<id>` |
| `oidc_issuer`, `oidc_sub` | TEXT | Verified issuer and subject |
| `display_name`, `email`, `picture_url` | TEXT | Provider profile with optional email and HTTPS picture |
| `groups_json` | JSONB | Last verified membership snapshot |
| `is_admin` | BOOLEAN | Whether the verified groups grant administrator access |
| `created_at` | TIMESTAMPTZ | Registration on this service |
| `last_login_at` | TIMESTAMPTZ | Most recent successful provider login |

A verified loss of required membership clears the group snapshot and
administrator flag, removes the account's browser sessions and unused
recovery token, and records `auth.membership_denied`.

The [profile API](protocol.md#profile-and-security) computes personal
counts and logical storage from a single snapshot. It counts visible
owned non-group sessions, including archived ones, alongside owned
tasks and projects. Device totals count distinct active account-wide
plugin and helper upload devices. Storage is the sum of message content,
compaction summaries, attached message files, task descriptions and
every owned task file revision. The file ledger includes the current
version. The total excludes physical database overhead.

### identities

Platform principals linked to a user. A principal links to at most one user.

| Column | Type | Description |
|--------|------|-------------|
| `principal` | TEXT | Primary key, e.g. `telegram:100000001`, `openclaw-weixin:<id>`, `astrbot:qq:<id>` |
| `user_id` | TEXT | `users.id` (`ON DELETE CASCADE`) |
| `link_method` | TEXT | `claim` or `admin` |
| `linked_at` | TIMESTAMPTZ | |

### claims

Single-use claim codes. Only the SHA-256 of the code is stored.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `clm_<timestamp>_<id>` |
| `code_hash` | TEXT | SHA-256 of the normalized code (unique) |
| `session_id` | TEXT | Session the claim hands over (`ON DELETE CASCADE`) |
| `principal` | TEXT | Principal the claim links |
| `created_at` / `expires_at` | TIMESTAMPTZ | `expires_at` = issue + 15 minutes |
| `redeemed_by` / `redeemed_at` | TEXT / TIMESTAMPTZ | Set once on redemption |

`claim_attempts` (`user_id`, `succeeded`, `attempted_at`) backs the per-user
redemption rate limit.

### web_sessions and oidc_login_states

Migration `057_remembered_devices` extends the original browser records.
`web_sessions` uses `id_hash` as the primary key and stores `csrf_hash`,
both SHA-256 digests of random cookie values. Each row belongs to a
`user_id` with cascading deletion. The unique `device_id` UUID and
coarse `device_label` identify a browser sign-in in the owner's device
list. Neither value authenticates requests.

| `auth_method` | `remember_hours` | Session expiry |
| --- | --- | --- |
| `oidc` | 0 | Fixed twelve hours for new sign-ins. Existing sessions retain their original expiry on upgrade. |
| `oidc` | 12, 24, 48 or 72 | No later than `last_seen_at` plus this window and no later than `created_at` plus 720 hours |
| `recovery` | 0 | At most one hour from creation with no renewal |

A foreground renewal updates `last_seen_at` and `expires_at` under a
row lock. Ordinary reads leave both timestamps unchanged. The database
checks both caps for remembered sessions and the fixed recovery limit.

`oidc_login_states` holds `state`, `nonce`, PKCE `code_verifier`,
`return_to` and `remember_hours` for ten minutes. Its primary key is the
SHA-256 digest of the `__Host-pcp_oidc` cookie. The callback consumes
the state once. Older pending states default to fixed expiry.

### user_recovery_tokens

Migration `058_recovery_login` allows one optional row per account.
`user_id` is the primary key and cascades on account deletion. The
unique UUID `revision` selects the token and protects replacement
against stale edits. `token_hash` is a SHA-256 digest bound to the
account, administrator status, client, group policy and public origin.
The server stores neither the secret nor the interaction samples.

`expires_at` must follow `created_at` by at most 720 hours.
`failed_since` and `failures` track a fifteen-minute retry window with a
maximum of eight failures. Redemption deletes the row and creates a
recovery session in the same transaction. Changing `oidc_issuer`,
`oidc_sub` or `is_admin` triggers deletion of any unused token and all
active recovery sessions for that account.

### oidc_provider_settings and oidc_provider_trials

Migration `059_oidc_provider` adds a singleton settings row with `id = 1`,
integer `revision`, `updated_at`, optional `encrypted_config` and a matching
`required_group` for membership checks. Both nullable fields are absent
together when no override is saved. `PCP_OIDC_USE_ENV=1` bypasses any
saved override without deleting it.
The issuer and redirect URI remain fixed by the deployment. A stable
`PCP_INSTANCE_SECRET` protects the override with AES-256-GCM bound to
that issuer and redirect URI.

Each ten-minute trial stores a unique `cookie_hash`, `browser_hash`
referencing `web_sessions.id_hash` with cascading deletion, the reviewed
`revision`, `state`, `nonce`, PKCE `verifier`, candidate `encrypted_config`
and creation and expiry times. A null candidate requests a reset.
The [provider verification flow](auth-oidc.md#changing-the-identity-provider)
checks the same administrator in the same browser before activating a
candidate. A successful change clears pending OIDC login states.
Changing group policy removes all other browser sessions. Changing
either group or the client ID clears unused recovery tokens.

### service_diagnostics

Migration `060_service_diagnostics` stores `enabled`, `first_admin_at`
and a nonnegative integer `revision` in the row with `id = 1`. On upgrade
the earliest surviving evidence from `ui_auth.last_used_at`, administrator
login times, OIDC browser sessions and administrator login events sets
the marker. With no such evidence debug mode starts enabled.

The first OIDC administrator session or successful break-glass token
verification sets `first_admin_at`, disables debugging and increments
the revision once. A later [debug setting](protocol.md#diagnostics)
change updates the flag and its revision while keeping the marker.
Initial setup stays closed. If the service cannot read this policy it
withholds detailed diagnostics.

### service_credentials, turn_grants, synced_turns

Migration 012. `service_credentials` stores plugin credentials (salted hash,
16-character lookup prefix, `principal_prefixes_json`, revoked/expiry).
`turn_grants` stores one live grant per (credential, `session_key`):
`principal`, `home_session_id`, `readable_session_ids_json`, `expires_at`,
`revoked_at`. `synced_turns` is the idempotency ledger (primary key
`session_id`, `external_key`) for `POST /service/sync`. Grants and ledger rows
cascade when their session is deleted.

### session_tokens

Scoped tokens for AI agents.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `tok_<timestamp>_<id>` |
| `session_id` | TEXT | Bound session (foreign key) |
| `token_hash` | TEXT | Salted hash of token |
| `salt` | TEXT | Salt for hashing |
| `name` | TEXT | Human-readable name (e.g., "Claude session") |
| `can_rename_session` | BOOLEAN | Allow session title suggestions |
| `revoked` | BOOLEAN | Soft revoke flag |
| `created_at` | TIMESTAMPTZ | Creation time |
| `expires_at` | TIMESTAMPTZ | Expiry; NULL means never expire |
| `last_used_at` | TIMESTAMPTZ | Last successful use |
| `token_prefix` | TEXT | First 16 chars for fast lookup |

**Expiration**: Tokens may be created with `expires_in` of `1h`, `24h`, `7d`
(default), `30d`, or `never`. `never` stores a NULL `expires_at`; tokens created
before expiration existed also have NULL and are treated as never-expiring.
Expired tokens are rejected at authentication time. Status is derived as
`active`, `expired`, or `revoked`.

**Constraints**:
- Primary key: `id`
- Foreign key: `session_id → sessions.id`
- Index: `session_id`
- Index on `token_prefix` for candidate lookup

**Capabilities**:
- Always: append messages to bound session
- If `can_rename_session = true`: suggest session title
- Never: access other sessions, manage topics, delete messages

**Note**: Raw token is shown only at creation, never stored.

### messages

Ordered conversation messages within one recording.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `msg_<timestamp>_<id>` |
| `session_id` | TEXT | Parent session (foreign key) |
| `topic_id` | TEXT | Denormalized topic (foreign key, nullable; NULL for uncategorized sessions) |
| `ordinal` | INTEGER | Order within session (1, 2, 3...) |
| `role` | TEXT | `user`, `assistant`, `system`, `tool`, `correction` |
| `content` | TEXT | Message content (markdown/text) |
| `content_type` | TEXT | `text`, `markdown`, `json` |
| `provider` | TEXT | AI provider (e.g., "anthropic", "openai") |
| `base_model` | TEXT | Model name (e.g., "claude-3-5-sonnet") |
| `provider_timestamp` | TIMESTAMPTZ | Provider's timestamp (if available) |
| `observed_at` | TIMESTAMPTZ | When recorded locally |
| `source_json` | JSONB | Raw provider response (optional) |
| `metadata_json` | JSONB | Extra metadata |
| `created_at` | TIMESTAMPTZ | Insertion time |

**Constraints**:
- Primary key: `id`
- Foreign key: `session_id → sessions.id`
- Foreign key: `topic_id → topics.id`
- Unique: `(session_id, ordinal)`
- Index: `session_id`
- Index: `topic_id`
- Index: `role`

Recording tokens can append messages and submit corrections as new
messages. An authorized human can edit or delete a wrongly recorded
message. These actions emit `message.edited` and `message.deleted`.
Deletion removes the row. New appends use `max(ordinal) + 1`, so gaps
are valid.

**Content**:
- Store pure text/markdown only
- If provider timestamp unavailable, use `observed_at` and `"unknown"` for provider/model
- Always populate `observed_at`

**Roles**:
- `user`: Human message
- `assistant`: AI message
- `system`: System instructions
- `tool`: Tool response
- `correction`: Correction to previous message

### compactions

Durable session summaries stored alongside raw messages, for when full message
upload is impossible. Compactions are **additional** records and never replace
messages.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT | `cmp_<timestamp>_<id>` |
| `session_id` | TEXT | Parent session (foreign key) |
| `summary` | TEXT | Required summary text |
| `timeline_json` | JSONB | Optional timeline |
| `decisions_json` | JSONB | Optional decisions |
| `requirements_json` | JSONB | Optional requirements |
| `open_questions_json` | JSONB | Optional open questions |
| `artifacts_json` | JSONB | Optional artifacts |
| `warnings_json` | JSONB | Optional warnings |
| `provider` | TEXT | AI provider |
| `base_model` | TEXT | Model name |
| `created_at` | TIMESTAMPTZ | Insertion time |
| `metadata_json` | JSONB | Extra metadata |

**Constraints**:
- Primary key: `id`
- Foreign key: `session_id → sessions.id`
- Index: `session_id`

### events

Recorded activity uses a shared ledger. An event may apply to the
instance or an account without referring to a session.

| Column | Type | Description |
| --- | --- | --- |
| `id` | TEXT | Primary key `evt_<timestamp>_<id>` |
| `session_id` | TEXT | Related recording, when applicable |
| `topic_id` | TEXT | Related topic, when applicable |
| `action` | TEXT | Event name |
| `actor` | TEXT | Actor, such as `human`, `human:<user_id>` or `plugin:<instance_id>` |
| `details_json` | JSONB | Action-specific metadata |
| `created_at` | TIMESTAMPTZ | Event time |

- Session and project changes include `session.created`, `session.renamed`,
  `session.archived`, `session.shared`, `session.unshared`,
  `session.project_assigned` and `project.definition_updated`.
- Recording events include `token.created`, `token.revoked`,
  `token.renamed`, `message.appended`, `message.edited`, `message.deleted`,
  `compaction.recorded`, `topic.created`, `topic.renamed` and `topic.archived`.
- Account security events include `auth.login`, `auth.membership_denied`,
  `auth.device_revoked`, `auth.recovery_generated` and `auth.recovery_revoked`.
- Configuration events include `oidc.provider_updated`,
  `site.diagnostics.updated`, `plugin.enrolled`, `plugin.renamed`,
  `plugin.settings_changed` and `plugin.revoked`. Credential values stay
  out of these events.

### Bark subscriptions and session activity

Migration 030 adds `notification_settings` with one encrypted Bark device key
and a list of subscribed events per user. `notification_deliveries` is a
transactional queue containing the recipient, event type, object ID, changed
field names, and retry metadata. The worker checks current object access
before retrieving a title for delivery. `notification_completions` deduplicates
stable provider turn IDs per session and reporter. `session_presence.activity`
tracks local work or idle state, and `expired_at` records a handled expiry.

Migration 037 adds `plugin_update_notifications`. Its primary key pairs the
instance ID with the release version. A claim survives delivery and retries,
and is removed when its plugin instance is deleted.

### schema_migrations

Track applied migrations.

| Column | Type | Description |
|--------|------|-------------|
| `version` | TEXT | Migration version (e.g., "001_initial") |
| `applied_at` | TIMESTAMPTZ | When applied |
| `checksum` | TEXT | File checksum for validation |

**Constraints**:
- Primary key: `version`

## ID format

Most application records use a prefix, a millisecond timestamp and
eight random hexadecimal digits, such as `ses_1797752599552_1c1682ed`.
Examples include `usr_` for users, `prj_` for projects, `pws_` for
workspaces, `pin_` for plugin instances, `ses_` for recordings, `tok_`
for recording tokens, `msg_` for messages and `evt_` for events.
Browser devices and recovery revisions use UUIDs. Singleton settings
use fixed keys. Treat each identifier as opaque and use explicit time
columns for chronology.

## Relationships

```text
users
  ├─ web_sessions ── oidc_provider_trials
  ├─ user_recovery_tokens (zero or one)
  ├─ plugin_instances ── connection_sessions ── sessions
  └─ projects
       ├─ project_aliases
       ├─ project_workspaces
       └─ task_projects ── tasks

sessions (optional owner, topic and project)
  ├─ session_tokens
  ├─ messages ── attachments
  └─ events
```

`app_instance`, `ui_auth`, `oidc_provider_settings` and
`service_diagnostics` are instance-level records.

## Indexes

### Performance-critical indexes

- `session_tokens(token_prefix)` selects candidates for credential checks.
- `sessions(topic_id)` and `events(session_id)` support resource lookups.
- `web_sessions(device_id)` uniquely identifies a browser sign-in.
- `web_sessions(expires_at)` and `oidc_provider_trials(expires_at)`
  support expiry checks and cleanup.

### Composite indexes

- `messages(session_id, ordinal)` orders recording history.
- `project_workspaces(device_id, directory)` identifies checkouts on a device.
- `connection_sessions(instance_id, local_key)` prevents a local key from
  being assigned twice within a connection.

## Migrations

Use the [migration guide](migrations.md) for upgrade order, verification
and rollback considerations. Keep `schema_migrations` in sync with
completed changes. Test upgrades on an existing database as well as a
fresh installation.

## Security considerations

### Token storage

The administrator and recording token verifiers use salted scrypt
hashes. High-entropy browser and plugin tokens use SHA-256 digests.
Provider overrides and pending OAuth credentials require recoverable
encryption. Protect the instance secret separately from the database.
Generated first-login administrator credentials can appear in protected
deployment logs. Rotate them promptly.

### Message content

Recordings can include sensitive user text, tool output and files.
Treat the database, backups and exports as confidential. Treat supplied
content as untrusted when rendering it or forwarding it to an agent.

### Access control

Browser access depends on ownership, linked principals, session class
and the specific route. Private resources such as personal recovery
settings and rule bodies have additional checks. An administrative role
does not grant access to another account's credentials. Recording
tokens bind to one session. Plugin writes check owner, credential scope
and the target recording. See the [security model](security.md).

## Example queries

### Get all messages for a session (chronological)

```sql
SELECT * 
FROM messages 
WHERE session_id = 'ses_1719099900_xxx'
ORDER BY ordinal ASC;
```

### Get session with topic info (admin view)

```sql
SELECT s.*, t.title as topic_title
FROM sessions s
JOIN topics t ON s.topic_id = t.id
WHERE s.id = 'ses_1719099900_xxx';
```

### Validate session token

First select candidate records by the 16-character prefix.

```sql
SELECT id, session_id, token_hash, salt, revoked, expires_at, can_rename_session
FROM session_tokens
WHERE token_prefix = $1
LIMIT 10;
```

The application then verifies the token against the stored hash and salt,
checks revocation and expiry, and verifies the requested session ID.
A prefix match alone provides no access.

### Get recent events

```sql
SELECT * 
FROM events 
WHERE session_id = $1
ORDER BY created_at DESC
LIMIT 50;
```

## Version history

### v0.1.0 (initial)

- All tables listed above
- Soft deletes for topics, sessions, tokens
- Immutable messages
- Audit events
- Migration tracking

### v0.1.3 (agent recording URL)

- Added `compactions` table for durable session summaries
- Session access tokens gained expiration choices (`expires_at`, NULL = never)
- Agent recording-URL + token model with public protocol discovery

### v0.1.4 (admin token rotation)

- Added `ui_auth.source` (`deploy` | `env` | `user`) for per-deploy rotation

### v0.1.5 (uncategorized sessions)

- `sessions.topic_id` and `messages.topic_id` made nullable (NULL = no topic)
- ChatGPT-style nav: collapsible topic groups with nested sessions

### v0.1.6 (token rotation default fix)

- Corrected the 003 backfill: credentials not set in Settings default to
  `deploy` and rotate each deploy (migration 005)

### v0.1.7 (public sharing + token revocation)

- Added `sessions.public` for read-only public sharing (migration 006)
- Token revocation API + dashboard modal; recording URL built from the page origin

### v0.1.8 (human fallback import)

- `POST /api/v1/sessions/:id/import` records a pasted agent fallback block,
  skipping messages already present (dedup by role + content)

### v0.1.9 (recording modes + token rename)

- Added `sessions.mode` (`wild` default / `exact`, migration 007) surfaced to the
  agent; token rename via PATCH; auto-distinct token names on creation

### v0.1.10 (message correction)

- Human admin may edit/delete messages (AI stays append-only); audited
  `message.edited` / `message.deleted`

### v0.1.15 (compaction rendering + mixed ingest + hardening)

- Compactions rendered as first-class content; `<PCP_INGEST>` / mixed ingest
  records messages + a compaction; shared config validator; API doc-drift test

### v0.2.0 (identity: Casdoor OIDC, ownership, claims)

- `users`, `identities`, `claims`, `claim_attempts`, `web_sessions`,
  `oidc_login_states`; `sessions.owner_user_id`, `sessions.principal`,
  `sessions.class` (migration 011)

### v0.2.1 (service sync)

- `service_credentials`, `turn_grants`, `synced_turns` (migration 012)

### v0.3.0 (broker)

- `service_credentials.kind`, `delegate_credential_id`; `turn_grants.origin`,
  `agent`, `delegate_credential_id`, `external_key`, `broker_credential_id`;
  `broker_replay` (migration 014). See [broker.md](broker.md).

### v0.2.2 (projects)

- `projects`, `project_aliases`, `project_workspaces`, `sync_conflicts`,
  `merge_tasks`; `sessions.project_id`, `context_title`, `context_summary`,
  `sync_clock_json`; `messages.external_message_id` (migration 013)

## Attachments (015)

`attachments` links immutable sanitized blobs to messages and sessions. Unique
`(session_id, external_key)` identifies retries; upload and blob SHA-256 values
distinguish source identity from normalized storage. No blob hash grants access.

`message_sync_keys` has `(session_id, external_id)` as primary key and a unique `message_id` reference. This ledger preserves legacy message identity without mutating append-only message rows.

`users.picture_url` is an optional HTTPS profile image from the verified identity token. Clients fall back to initials. OpenSearch is a derived session index, not the source of truth or an access-control store.

## Plugin instances (027)

Migration 027 introduced `plugin_instances` and an optional
`sync_receipts.snapshot_hash` for verified ordered turns. Migration 031
extended connections with session scope, purpose and expiry.

| Connection fields | Meaning |
| --- | --- |
| `id`, `owner_user_id` | Connection identifier and owning account. Account deletion cascades to its connections. |
| `device_id`, `label` | Stable plugin device ID and editable display name. Browser sign-in UUIDs are separate. |
| `token_hash`, `revoked`, `credential_expires_at`, `rotated_at` | Unique SHA-256 digest of the high-entropy credential and its status |
| `client_type`, `purpose`, `scope_session_id` | Plugin, helper or manual client, upload or resume access and optional single-session scope |
| `desired_config`, `revision` | Human-selected sync settings and integer revision starting at 1 |
| `report`, `last_seen_at`, `last_confirmed_sync_at` | Latest structured observation, last check-in and last confirmed upload |

A rename, settings change or revocation requires the owner's current
revision and increments it. A rename preserves the credential, device ID,
grants and settings. The sync configuration contains `sync_enabled`
and `poll_seconds`. Migration 029 clears prior model and reasoning
settings. These fields remain null so remote settings do not override
local model selection.

`plugin_bind_requests` holds a ten-minute request with separate approval
and polling hashes, client metadata, selected owner and configuration,
and a digest of the locally generated credential. Helper OAuth requests
can include an encrypted pending credential and enforce throttled
one-time claims.

`connection_sessions` links a connection to a recording with primary key
`(instance_id, session_id, purpose)`, optional `local_key` and `expires_at`.
An account-wide plugin or helper may resume its owner's active non-group
sessions. Upload to an original recording requires the corresponding
writer grant. Manual credentials bind to one session and purpose.
Revocation, expiry, archive, group class and owner mismatch block access.

`plugin_update_notifications` deduplicates opted-in update alerts by
instance and release version. The [connection API](protocol.md#connections-presence-and-session-files)
also exposes release availability at check-in. The server derives
workspace keys from eligible checkout roots and the instance ID for
local project matching.

### task_versions

`task_versions` is an append-only task activity ledger introduced by migration
034. Each row stores the task id, actor, action, changed fields, and before and
after task snapshots. The task id is intentionally not a foreign key, so the
history remains readable after a task is deleted. A confirmed revert applies a
previous snapshot and writes a new `task.reverted` row with `reverted_version_id`.
Task and session reassignment triggers capture direct SQL organization changes as
well as application writes.

## Lifecycle and task context (migrations 035–036)

Migration 038 adds `task_context_policies.launch_key` (unique per owner),
`task_published_briefs` (owner revisions and message references) and
`context_history_snapshots` (one frozen source per read grant, removed on grant deletion).

`session_writer_locks` holds the connection/run lease, acquired/heartbeat/expiry
timestamps; `session_writer_runs` retains ended/superseded runs. INSERT guards
on messages and compactions require transaction-local writer identity once a
session is managed. Generated title/summary markers on sessions and tasks protect
human edits from automatic naming.

`task_context_policies` stores task owner, selected connection IDs, enable state
and revision. `task_context_revisions` snapshots title/description and generated
provenance. `task_context_grants` stores token hash, connection, home session/run,
policy root, scope hash and expiry. Moves retire existing owner grants; every
read recomputes source authorization. See [lifecycle](session-lifecycle.md).

`session_continuations` (039) maps one destination to a source, original parent,
owner, reported platform and launch time. Deleting the source clears its pointer;
deleting the destination removes the link. A null policy on a context grant
can represent default account-device sharing. Every grant requires a valid
writer and matching task ownership and lineage.

`session_spawns` (040) is a directed forest of session IDs. `child_id` is
unique; `parent_id` points to the immediate spawning session. A pending claim
keeps the reporting `instance_id` and device/adapter-qualified `parent_key`
until an authorized binding exists. Removing either session removes only the
edge, not the other session. Depth is computed from visible edges, starting at
zero. Task moves, context policies, undirected links and continuations are
separate from this tree. A spawn never grants transcript access.

`task_delegations` (041) pairs a unique spawned session with the unique task
allocated in its registration transaction. `initial_parent_id` fences pending
placement; `creator_id` and `parent_task_id` are set once on resolution. They
do not follow later moves. `completion_id` and `completed_at` survive reopening;
`archived_at` is the execution cutoff for each archived worker, including
descendants. `delegation.created`, `delegation.completed` and
`delegation.reopened` events record the transitions.

Migration 042 protects established device, agent and native thread bindings
on sessions. New claims are serialized by owner, agent and normalized native
ID. Existing duplicates remain distinct; OpenCode IDs are case sensitive.

## Component preferences and measurements

`users.component_preferences` is a sparse JSON object keyed by component ID.
Absent keys default to enabled. Deployment switches always take priority.
This setting never confers access to an account, session or measurement.

`session_stats` identifies each message, turn, model report or tool event by
`(session_id, event_key)` and references its recorded message. Deleting a
message or a session cascades to its measurements. A partial unique index
allows only one message measurement per anchor. The time fields are UTC epoch
milliseconds and elapsed milliseconds. Token counts can be partial. Cached
input and reasoning output remain subsets of input and output respectively.
Null means unreported. The optional `detail` JSONB object on a tool event
accepts a controlled name, command labels and sanitized public source links
for web actions. Raw command lines, arguments, file names and results stay
out of the measurement. `sync_receipts.stats_instance_id` and `stats_run_id` bind a
writer to the snapshot it verified.

The nullable `session_stats.action` records a closed set of explicit timing
labels. A check constraint pairs each label with its tool or model event.
Only the elapsed response itself can carry counters among model timing
rows. Replays can add missing detail, refine known generic tool labels and
preserve an earlier response interval over a delayed token timestamp when
the recorded counters agree. Identity, message anchors and terminal states
remain stable.
Core derives closed Approval waits at read time from the owner's visible
board revisions. It stores no additional decision history in Stats.

## Private ChatGPT history

`chatgpt_conversations` maps an account and conversation UUID to a session.
Its optional folder ID, source timestamps and branch tip are separate from
the public session fields. `chatgpt_web_groups` maps an owner and normalized
folder name to a private parent. The import ledger keeps message ordinals
stable. Later reports can fill missing model, usage, timestamp and tool
fields without replacing text, duplicating measurements or moving tasks.

## Approval storage

`approval_auto_policies` stores each owner’s opt-in, strict threshold,
version and last change. A missing policy means manual review. Automatic
answers keep their original policy snapshot, score and reason in the
question and its history. Policy changes also create audit events.

`approval_questions` binds a request UUID to the account, task, optional
project, session, plugin, device, native thread, run, grant time and expiry.
The current JSON question and append-only revision history share one row lock.
A decision has its own ID, option, reason and timestamp. Claim and acknowledgment
are separate transitions. Expiry and offline status use the database clock.
Moving or archiving a session cancels outstanding requests. Permanent session
deletion removes its private questions. `approval_request_ids` retains only
the SHA-256 digest of each request UUID so an old review cannot apply to
another question. `approval_previews` stores the owner,
a digest of the exact reviewed list and a short expiry. Confirmation deletes
the matching preview atomically. A subsequent preview cleans expired entries.

## Private instructions, outcomes and task assets

A project with `maintenance_device_id` is unique per owner and device.
Re-enrollment preserves its ID and name. The project has an all-local-drives
scope with no aliases, remote repositories or checkout paths. Direct task
links and active session assignments enforce the same owner and device.

`rule_nodes` pins an owner, project identity and optional task. Only an
account addition under `pcp:global` can have a null project and null task.
`rule_bodies` deduplicates Markdown by SHA-256 within that owner.
`rule_revisions` preserves publication state, matching conditions and
provenance. `rule_task_projects` links a branch privately. A
`rule_deliveries` entry counts refreshes for an exact session, task,
project and resolution digest without storing rendered prompts.
Every revision stores a nonblank `applicability` condition.
`rule_task_decisions` keys the agent choice by owner, task, node, revision
and scope digest. The deciding session supplies attribution only.
`rule_session_overrides` records the owner's reason, session, choice,
approval time, expiry and revocation against that task decision.
Global deliveries use the same identity with a null project. A null-safe
unique index deduplicates refreshes. `rule_source_scans` stores the last
reviewed head, status and file digests by owner, project and repository.
A source-derived addition retains `rule_revisions.citation` independently
of its current body. `rule_condition_checks` stores an observation per
decision and session. `rule_application_reports` stores one outcome and
evidence note for each confirmed retrieval event and selected rule key.
Both delete with the corresponding private evidence.

`session_outcomes` records each owner decision against evidence from
the recorded turn. `session_health_revisions` invalidates old evidence
after mutable changes. `task_assets` stores the current hash, version,
size and cumulative write count for each task note. `task_asset_versions`
keys a hash, byte length and save time by file ID and version. Each row
inherits the parent’s owner and task. The capture trigger runs in the
same transaction as creation, editing or restoration. See
[the migration notes](migrations.md).

## Notification destinations and startup

Migration 052 extends `notification_settings` with the provider and enabled
state. The web inbox and SMTP each use one row per user. Bark retains one
row per device. `notification_inbox` stores the event identity, kind, source
reference and read time. Delivery history identifies the provider. SMTP
settings hold an encrypted connection, verification digest and an expiring
challenge. `notification_smtp_rate` limits test mail per account.
`notification_runtime` records the newest version observed at app startup.

Migration 064 adds `notification_defaults` by user and one encrypted site
sender in `notification_smtp_server`. Each enabled destination stores its
effective event list and whether to follow the user's defaults. Named email
subscribers use a verified target address. Legacy personal SMTP credentials
stay excluded from delivery. Each destination's attempts keep the shared
event ID and their own device ID. A deferred session creation trigger
resolves final ownership at commit.

## Conditional rules and grouping

Migration 066 reuses the stored Markdown and its digest, retaining existing
revisions. A rule's applicability text describes when to act. Its body
specifies the action. Optional paths narrow the scope. Eligible instruction
snapshots in active projects become unpublished drafts for review. Condition
checks, applied outcomes and delivery receipts remain separate records.

Migration 075 adds `rule_revisions.change_scope` to the summary in `title`,
the trigger in `applicability` and the Markdown action in `rule_bodies`.
It backfills a description from the existing binding and paths. A legacy
insert inherits the most recent scope for the same rule. The new field
changes neither access checks nor past revisions' body digests.

`rule_task_grouping` maps an owner's normalized labels to eligible root
task IDs. A mapping pins a global rule and its exact published revision.
One version UUID protects a mapping update from concurrent edits. A
partial unique index permits at most one unlabeled default per owner.
The mapping is consulted only when a new task needs a parent.

## Browser conversation imports

The [pairing flow](protocol-connections.md#web-plugin-pairing) in the
ChatGPT userscript v1.2.0 uses `web_plugin_pairings` from
[migration 076](migrations.md#076-web-plugin-pairings). Each request has
a UUID `pair_id`, a provider, creation and expiry times and three SHA-256
digests. `credential_hash` covers the complete browser token, `device_hash`
covers the polling secret and `code_hash` covers `pair_id`, a colon and the
uppercase hyphenated user code. The first two digests are unique.

`failed_attempts` tracks incorrect codes. `next_poll_at` and `poll_interval`
control retries. Approval sets `owner_id`, `approved_session_hash` and
`approved_at` together. Deleting the user or approving web session
cascades to the pending request. A successful claim consumes the row
and inserts the digest in `chatgpt_import_tokens` in one transaction.
Pairing creates no `plugin_instances` row or conversation.

`chatgpt_import_tokens` stores a token digest, owner, display name, timestamps
and revocation state for both paired and manually issued credentials.
`last_used_at` records the latest successful bearer import, including
a retry that accepted zero new messages.

`chatgpt_conversations` maps the owner's conversation UUID to one private
session. `chatgpt_import_receipts` records the original
digest and ordinal for each session and message UUID. Retries preserve
owner edits, removals and compaction. Writers skip ordinals of removed
imports when allocating positions. Tokens can rotate independently of
the session and message identities. Both import routes can set
`active_leaf_id` only from a new or unchanged live message in that batch.
An old receipt alone cannot select an edited or deleted branch tip.

## Approval branches and private examples

Approval history stores each question snapshot with optional display and
source labels. Integer revisions guard writes. `approval_branch_numbers`
keeps a counter for each opaque branch key so concurrent writers cannot
issue the same sibling label. A branch never inherits a decision.

`approval_html_previews` stores one immutable UTF-8 page per approval,
revision and option. Each row has a unique UUID and a checked SHA-256
digest. Its approval supplies the owner, task, session and project. Deleting
the approval removes its pages. The Artifacts folder is a view of these
records. It has no separately writable path or upload directory.

For a session without a project, the first uploaded page can bind the
folder to the task’s explicit primary or sole project. For a task-only
folder the owner may later confirm a single eligible project. The table
`approval_preview_projects` stores one row per linked approval. Its
`legacy_unowned` flag distinguishes projects with no owner from owned
projects. Reads and uploads check the same link and ownership status.
Only administrators can use unowned projects on their own tasks.

The row belongs to the approval. Project deletion leaves the ID in
place and the folder inaccessible. Existing history entries with
`preview_project_id` continue to require direct ownership. Linking keeps
the original question, revisions, session and previously issued page
references intact.
