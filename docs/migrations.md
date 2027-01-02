# ContextShare migrations

## Overview

The deployment initializer in `scripts/deploy-init.js` and the runtime
setup path in `src/lib/setup-schema.ts` both install the required
PostgreSQL schema. They use the `schema_migrations` ledger to track
applied changes. SQL files in `drizzle/` also define constraints,
functions and triggers that a schema-only synchronization can miss.

## Applying migrations

Back up the database and keep the deployment secrets available separately.
Test a clean installation and an upgrade on an isolated database. Run the
normal deployment initializer, then repeat initialization and check the
ledger. A build may rotate a generated emergency administrator token.
Use the same deployment settings on every replica.

Open **Server status** at `/server-status` to confirm setup. Detailed
diagnostics require an administrator and [debug mode](security.md#diagnostics).
If a setup probe fails, inspect deployment logs and database connectivity
before retrying.

## Generating migrations

Use `npm run db:generate` to draft changes from the Drizzle model.
Review the SQL for destructive operations, required backfills and
idempotency. Include the reviewed change in both initialization paths
and test it on fresh and upgraded databases. Generated SQL alone does
not register a migration with the running application.

## Migration principles

### 1. No destructive changes

**Wrong:**
```sql
DROP TABLE messages;
```

**Correct:**
```sql
-- Add new column instead
ALTER TABLE messages ADD COLUMN metadata_json JSONB DEFAULT '{}';
```

### 2. Preserve data

Migrations should never delete existing data. If a column is no longer needed, mark it deprecated but don't remove it.

### 3. Idempotent where possible

Use `IF EXISTS`, `IF NOT EXISTS`, or check conditions before applying changes.

### 4. Test migrations

Always test migrations on a fresh database or copy of production data before deploying.

## Current migrations

### 0000_initial

Initial schema creation:
- `app_instance` table
- `ui_auth` table  
- `topics` table
- `sessions` table
- `session_tokens` table
- `messages` table
- `events` table
- `schema_migrations` table
- All indexes

### 0001_agent_recording

Agent recording-URL model (idempotent, data-preserving):
- `compactions` table for durable session summaries (additional records, never
  replacing raw messages)
- Defensive `ALTER TABLE session_tokens ADD COLUMN IF NOT EXISTS expires_at`
  (NULL means never expire; pre-existing tokens keep NULL)

The same statements run through the idempotent `ensureDatabaseSchema()` bootstrap
so fresh deploys and existing databases converge to the same schema.

### 0002_admin_token_source

Admin credential provenance (idempotent, lockout-safe):
- `ALTER TABLE ui_auth ADD COLUMN IF NOT EXISTS source text` (nullable)
- `UPDATE ui_auth SET source = 'user' WHERE source IS NULL` so a pre-existing
  credential is treated as user-managed and is never auto-rotated by a deploy

`source` is `deploy` (auto-generated, rotated each deploy), `env`
(`PCP_ADMIN_TOKEN`), or `user` (set in Settings). New installs default the
column to `deploy` and deploy initialization sets it explicitly.

### 0003_optional_topic

Uncategorized sessions (idempotent, data-preserving):
- `ALTER TABLE sessions ALTER COLUMN topic_id DROP NOT NULL`
- `ALTER TABLE messages ALTER COLUMN topic_id DROP NOT NULL`

A session (and its denormalized messages) may now have no topic. The foreign key
remains; NULL is simply allowed. Existing rows keep their `topic_id`.

### 0004_default_token_rotates

Corrects the 003 backfill. Migration 003 marked pre-existing admin credentials
`source = 'user'`, which preserved them forever and stopped per-deploy rotation.
The intended default is to rotate the deploy-generated token each deploy; only a
token set in Settings (tagged `user` after this migration) is preserved. A
one-time, self-guarded data-modifying CTE resets the mis-marked rows to
`deploy`:

```sql
WITH applied AS (
  INSERT INTO schema_migrations (version, checksum)
  VALUES ('005_default_token_rotates', 'reset_legacy_user_source')
  ON CONFLICT (version) DO NOTHING
  RETURNING version
)
UPDATE ui_auth SET source = 'deploy', updated_at = now()
WHERE source = 'user' AND EXISTS (SELECT 1 FROM applied);
```

Because the UPDATE runs only when the migration record is newly inserted, it
never re-clobbers a genuine Settings-set token created after it applies.

### 0005_public_session

Public read-only sharing (idempotent, data-preserving):
- `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS public boolean NOT NULL DEFAULT false`

Existing sessions default to private. When `public` is true the session is
readable without the admin token via `GET /api/v1/public/sessions/:id`.

### 0006_session_mode

Per-session recording mode (idempotent, data-preserving):
- `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'wild'`

`wild` (default) lets the agent redact secrets it judges unsafe; `exact` asks for
verbatim recording. Existing sessions default to `wild`.

### 0011_identity (v0.2.0)

Casdoor OIDC identity and session ownership (idempotent, data-preserving, only
additive):
- New tables `users`, `identities`, `claims`, `claim_attempts`,
  `web_sessions`, `oidc_login_states`
- `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS owner_user_id` (nullable FK to
  `users`, `ON DELETE SET NULL`), `principal` (nullable) and
  `class text NOT NULL DEFAULT 'unattributed'` (CHECK `trusted`/`unattributed`/`group`)
- Indexes on the new foreign keys and lookup columns

Both `scripts/deploy-init.js` and `ensureDatabaseSchema()` use the original
identity migration. Jenkins checks the bootstrap order in
`tests/schema-parity.test.ts` and verifies account behavior in
`tests/identity.test.ts`.

Rollout notes:
- Every existing session becomes `unattributed` and unowned, i.e. visible to
  admins only, until it is claimed or an admin sets its `principal`.
- The admin-token login stops working on upgrade unless
  `PCP_BREAK_GLASS_ADMIN_LOGIN=1`; configure the `PCP_OIDC_*` variables first.
  Agent recording tokens and scoped manager tokens are unaffected.
- Rollback to v0.1.x is safe: the old code ignores the new tables and columns.

### 0012_service_sync (v0.2.1)

Service sync for channel plugins (idempotent, only additive): tables
`service_credentials`, `turn_grants`, `synced_turns` and their indexes. Applied
by `scripts/deploy-init.js` and `ensureDatabaseSchema()`. No existing data
changes. Rollback to v0.2.0 is safe (the tables are ignored).

### 0013_projects (v0.2.2)

Cross-machine projects (idempotent, only additive): tables `projects`,
`project_aliases`, `project_workspaces`, `sync_conflicts`, `merge_tasks`;
nullable or defaulted columns `sessions.project_id`, `context_title`,
`context_summary`, `sync_clock_json` and `messages.external_message_id`; their
indexes. Applied by `scripts/deploy-init.js` and `ensureDatabaseSchema()`.
Existing rows are untouched (all new columns NULL or `{}`), so a v0.2.1
database upgrades in place; `tests/projects-db.test.ts` builds a v0.2.1
database with data and upgrades it twice. Rollback to v0.2.1 is safe (the old
code ignores the new tables and columns). Organizing existing sessions into
projects is a separate, explicit operator step (see
[projects.md](projects.md#reorganizing-imported-sessions-operator-runbook)).

### 0014_broker (v0.3.0)

PCP broker (idempotent, only additive): `service_credentials.kind`
(`channel` default, `ingress`, `broker`) and `delegate_credential_id`;
`turn_grants.origin` (`service` default, `broker`), `agent`,
`delegate_credential_id`, `external_key`, `broker_credential_id`; table
`broker_replay` (stamp nonce / platform message ledger) and its index. Existing
credentials become `channel`, existing grants `service`; nothing else changes.
Rollback to v0.2.2 is safe (the old code ignores the new columns and table;
broker grants are never matched by its lookup).

### 031_connections (server 0.4.18 / plugin 0.4.4)

Purpose-bound local connection authorization is additive and data-preserving:
`plugin_instances` gains client purpose, optional one-session scope, credential
expiry and rotation timestamps; `plugin_bind_requests` gains helper/OAuth
metadata, encrypted pending credentials and poll throttling; and
`connection_sessions` records owner-approved upload/resume access for a specific
session. Existing active instances receive a 30-day credential expiry and only
unambiguous device/session pairs are adopted. Both bootstrap paths apply the
migration idempotently. The OAuth device flow never stores a plaintext pending
credential and claims it once.

## Checking migration status

Query the ledger for installed schema changes.

```sql
SELECT version, checksum, applied_at
FROM schema_migrations
ORDER BY applied_at, version;
```

`app_instance.version` records the application version written during
deployment. Use the individual ledger entries to confirm migrations.

## Rollback

Review the relevant migration notes before restoring an older image.
Preserve new tables, triggers and data where the previous release can
safely use the upgraded schema. Verify that the old application enforces
the same access rules before reopening the service. PostgreSQL backups
and matching private file storage must be restored together when needed.

## 015 — attachments

Additive `attachments` table with session/message foreign keys, replay identity
and blob metadata. Both schema bootstrap paths register `015_attachments`.
No existing message or identity is rewritten. Blobs are backed up separately.

## 016 — legacy message sync identities

`message_sync_keys` aliases external IDs to existing messages. The first ID-based replay does not update messages or change their ordinals. Both bootstrap paths register the additive table.

Migration `024_user_picture` adds nullable `users.picture_url`; verified Casdoor logins refresh it. Existing accounts need not be backfilled.

### 0026_sync_receipts

Durable server-confirmed sync metadata (`sync_receipts`) is keyed by the PCP
session and stable source key. It records provider, device, source fingerprint,
source update time, confirmed cursor, attempt/confirmation timestamps, adapter
deployment version, and a bounded state (`synced`, `queued`, `failed`,
`conflict`, or `never`). It stores no transcript content or credentials. The
manager lookup route exposes the current receipt, while adapter writers update
it only after the remote cursor has been confirmed.

### 027_plugin_instances

Adds owner-scoped pull-only plugin settings, credential hashes, observed reports,
revocation and last contact; adds `sync_receipts.snapshot_hash` for checked handoffs.
Runtime initialization, deployment initialization and SQL migration are idempotent.
Existing sessions and credentials are preserved.

### 028_plugin_bind_requests

Adds expiring, single-use, user-approved device binding requests. Existing plugin
instances and session ownership are unchanged.

### 029_plugin_unknown_model

Clears stored plugin model and reasoning defaults. The MVP leaves these values
unknown so PCP cannot overwrite a local Codex profile or session with an incorrect
model policy.

### 034_task_versions

Adds the append-only `task_versions` ledger, task mutation snapshot trigger,
and session-to-task reassignment trigger. Reverts require an explicit
confirmation request and create a new history record. Existing task and session
identity values are preserved.

### 037_plugin_outdated_notifications

Both bootstrap paths create `plugin_update_notifications` once. The composite
key `(instance_id, release_version)` prevents repeat alerts across restarts or
rollbacks. The claim and all subscribed deliveries commit together. Existing
reports, credentials and subscriptions are unchanged.

## 035–036: writer lifecycle and task context

Follow-up `038_context_launch.sql` adds opt-in repository routing, structured
publications and grant-scoped message snapshots. No existing policy is enabled
and no historical task is modified by the migration.

`035_session_writer_locks.sql` adds writer leases, retired runs, generated metadata
markers, and transcript INSERT fencing. `036_task_context.sql` adds explicit
subtree policies, title/description revision capture, hashed read grants and move
revocation. Both are idempotent and registered in deploy and runtime bootstrap.
They preserve existing data and default to no context-sharing policy. Old clients
can write never-managed sessions; managed sessions require the new lifecycle.

## 039: Account continuations

`039_session_continuations.sql` adds source and destination links and a latest
launch index. `policy_task_id` can be null on a source-only context grant.
Both initialization paths install this idempotently without rewriting history.

## 040: Agent session hierarchy

`040_session_spawns.sql` creates the session edge table and indexes for parents
and unresolved native IDs. Setup and deploy initialization both install it.
No existing session is rewritten or classified from its name or task. An
existing session can acquire a link when its adapter reports the parent on start.

## 041: Dedicated delegation tasks

Both bootstraps install `041_task_delegations.sql` after 040. This additive
migration records provenance and completion receipts for new assignments.
It does not classify, move or archive historical sessions or tasks on upgrade.

## 042: Immutable session bindings

Both bootstraps install `042_session_bindings.sql` after 041. It indexes native
IDs by account and agent and installs an identity guard. Historical copies
stay separate. Neither this migration nor 041 retires credentials.

## 043 — Approval inbox

Both bootstrap paths apply `043_approval.sql` after migration 042. It creates
two new tables and a session binding trigger. No historical messages or
bindings are rewritten. Test a fresh schema and replay after restoring a
pre-043 dump. Preserve a linked task and session across both passes.
To roll back, stop new waits, reconcile pending claims by decision ID, set
`PCP_APPROVAL_ENABLED=false` and restore the previous image. Retain the tables
and receipt files for audit. No destructive down migration is required.

## 044 and 045 — Approval authority and request IDs

Migration 044 cancels pending questions on task transfers, device revocation,
sync suspension and thread replacement. Restoring access leaves those
questions cancelled.

Migration 045 reserves the SHA-256 digest of every existing request UUID.
A trigger reserves new IDs in the same transaction as question creation.
Permanent session deletion still removes questions and decisions. The
digest stays reserved so an old form or preview can never approve a new
question using a retired ID. Preserve `approval_request_ids` when backing
up or restoring the database.

## 046 and 047 — Session measurements and component preferences

Migration 046 creates `session_stats` and two nullable fields on
`sync_receipts`. Existing receipts remain valid for recording. A writer must
verify again under its own instance and run before adding measurements.
No historical message is rewritten and no measurement is inferred.

Migration 047 adds `users.component_preferences`. Existing accounts start with
an empty object and inherit the deployment switches. The Settings endpoint
updates one boolean at a time under the owner lock.

Both migrations are additive and idempotent. Jenkins restores a pre-043
database, runs both boot passes and checks the prior account and session.
For rollback stop measurement uploads and use the previous application
image. Keep the new rows and columns in the database and its backups.

## 048 — Optional session timing actions

Migration 048 adds nullable `session_stats.action` and a constraint on
allowed labels, event kinds, timing and counter combinations. It is
idempotent and leaves existing events, receipts and Approval history intact.
Older clients continue to omit the field. Apply this migration before
advertising `stats_timing_version: 1`. On rollback keep the column and
constraint so an older image can write events with no action.

## 049 through 051

Migration 049 adds versioned session outcome evidence and append-only
owner decisions. Migration 050 records private task asset metadata and
write quotas. Migration 051 adds owner-scoped rule content, nodes,
revision history, private project bindings and delivery receipts. Both
setup paths use the same SQL files. Jenkins replays them and verifies
the schema and the existing Settings sign-in credential on a restored
database. Importing Git snapshots is a separate operation.

### 052_notification_providers

Migration 052 preserves each Bark key, device, subscription list, queued
delivery and history entry. It adds provider state, private inbox rows,
SMTP verification and test throttling, approval revision checks and an
upgrade marker initialized from the last installed version. Startup updates
the marker and queues eligible events in one transaction. The Jenkins
restore test covers 051 data, repeat initialization and a second startup.

### 053_task_bridges

The core bridge table stores a directed reader and source, owner, revision,
decision and a fingerprint of the two paths. Requests start pending.
A change to ancestry or context policy invalidates affected links and
revokes stale grants. Audit events contain identifiers and decisions.
Replaying the migration preserves existing decisions. The runtime gate
checks the checksum, columns, endpoint function and four enabled triggers.
A rollback can retain the table. Older application versions ignore it.
Context usage goes to the existing core event log.

## 055 — Session action details

Deploy migration 055 before advertising the Stats detail capability.
It adds a nullable JSONB field to `session_stats` and permits measured
response and post-tool intervals. Existing rows retain their keys and
usage. The startup check verifies both constraints. Keep the schema
during rollback. An older Stats reader may reject new action labels.
Disable the Stats component for a rollback to a reader that lacks them.

## 056 — Private document revisions

Run migration 056 before enabling document history in Artifacts 0.3.0.
It creates `task_asset_versions` and a trigger that captures each new
version alongside the current pointer. Replaying the migration preserves
existing rows and versions. Each pre-migration file starts at its actual
current version. Orphaned objects cannot be assigned to an earlier
revision safely.

Keep both the table and capture trigger during rollback. Older application
writes still create history. Restore the database and matching private
task storage together. The restore check verifies current and historical
objects against their stored digests and lengths.

## 057 through 060 — Sign-in and service diagnostics

Both initialization paths apply these SQL files in order. Existing
accounts retain ownership of their sessions, projects and tasks.

| Migration | Upgrade behavior |
|---|---|
| `057_remembered_devices` | Adds a browser UUID, label, sign-in method and inactivity period to `web_sessions`. Existing sessions keep their fixed expiration. Existing pending OIDC logins default to a fixed session. Database checks cap remembered sessions at 72 hours of inactivity and 720 hours from sign-in. |
| `058_recovery_login` | Adds `user_recovery_tokens` with one optional hashed token per account, an expiry and retry counters. No tokens are generated on upgrade. A trigger invalidates a user's recovery token and recovery sessions if their issuer, subject or administrator role changes. |
| `059_oidc_provider` | Creates `oidc_provider_settings` with no override and a separate `oidc_provider_trials` table for ten-minute verifications. Existing deployments initially use their six OIDC environment values. Replaying the migration preserves saved settings and revisions. |
| `060_service_diagnostics` | Adds `service_diagnostics` with its own revision and first administrator timestamp. It uses surviving sign-in records to disable debug mode on existing installations. Without evidence of an administrator sign-in, debug starts enabled. The first administrator sign-in switches it off once. |

After upgrading, review **Settings → Admin Settings → Deployment → Debug
mode**, especially if old sign-in history was purged. Confirm the footer's
**Server status** page works with debug off. Check that a member can sign
in, see existing work and manage their own signed-in browsers. A recovery
sign-in expires after one hour and cannot be renewed.

Back up `PCP_INSTANCE_SECRET` separately. Encrypted overrides are bound
to the deployment's issuer and callback. See [provider changes and
recovery](auth-oidc.md#changing-the-identity-provider) before moving an
installation or changing either URL.

An older release may treat recovery sessions as ordinary OIDC sessions,
ignore provider overrides or expose diagnostics by default. Before a
rollback, confirm that the deployment's client and groups still enforce
the intended policy. End incompatible browser sessions and pending login
attempts before serving traffic. Restoring an older backup can also
restore previously spent tokens or revoked sessions. Invalidate affected
credentials before reopening access.

## Core 0.4.60

Back up PostgreSQL before rollout. Migration `061_device_maintenance`
adds a fixed project per registered owner and device and provisions future
enrollments. It preserves existing names, project IDs and assignments.
Compare the number of distinct active upload devices with their matching
projects. Check that aliases, remotes and directories are empty.

Migration `062_task_rule_decisions` backfills a scope-based condition for
every existing revision before requiring a nonblank value. Review these
conditions in Rules. No decision or exception is granted during migration.
The migration adds separate decision and approval history tables. Replaying
both scripts preserves conditions, memberships and approved choices.

Deploy Conditional Rules 0.4.1 with this schema. Older editors cannot write
the required condition. If a rollback is necessary, disable Rules writes
and delivery until a compatible package is available. Keep the additive
schema and preserve the pre-upgrade backup.

## Core 0.4.62

Apply `063_context_retrievals` before Conditional Rules 0.4.4. It adds
a private table for response acknowledgements, a separate per-rule vote
table and indexes for active project histories. Existing delivery checks
and earlier usage events stay unchanged. They cannot establish receipt.

`064_notification_subscribers` seeds user defaults from each existing
inbox once. Existing remote recipients retain their event selections.
The migration cancels queued personal mail and preserves its history.
Configure a new site sender under **Admin Settings → Outgoing email**.
No previous user's credentials become server credentials.

Both setup and deployment apply these migrations in order. Verify both
migration checksums and the private tables before enabling workers. Keep
the pre-deployment backup. A rollback to code expecting personal SMTP
settings requires stopping dispatch first and reviewing the saved state
before enabling an older worker.

## Core 0.4.63

Apply `065_rule_evidence` before Conditional Rules 0.4.5 on PostgreSQL 15
or newer. The migration allows owner-only global additions, installs a
null-safe unique delivery index before removing the former primary key and
adds a citation field to rule revisions. The source scan, condition check
and application report tables start empty. Historical choices, receipts
and ratings keep their original meaning.

Run both initializers on a disposable database and repeat the migration
against an existing schema. Verify the ledger checksum `rule_evidence_v1`,
the three tables and `rule_deliveries_identity`. Keep the verified backup
and the component manifest together. A rollback that restores non-null
project IDs needs a matching backup if any global rules have been created.

## Core 0.4.66

Take a verified database backup, retain the previous component manifest
and apply the following in order. Both setup and deployment use the same
ledger. Repeat initialization on a restored copy before upgrading.

| Migration | Effect and verification |
| --- | --- |
| 066 | Converts eligible stored `AGENT.md` and `AGENTS.md` instructions into scoped Markdown drafts. Compare the body digest, condition and path filters. Repeating the import must preserve edited and retired copies. |
| 067 | Adds the per-owner task grouping table and the unique default index. Existing task parents stay unchanged. |
| 068 | Adds browser import token hashes, conversation links and message receipts with permanent ordinals. No browser is connected automatically. |
| 069 | Adds the approval branch counter. Existing integer revisions remain valid. |
| 070 | Adds immutable approval HTML pages. Check the approval foreign key, distinct option pins and digest constraint. |

Use ContextRules 0.4.7, ContextApproval 0.2.4 and ContextArtifacts 0.3.3
with this host. Check the migration ledger and runtime health before
publishing imported drafts or enabling grouping. On rollback, stop new
imports and edits, preserve the additive tables and restore the matching
application and component versions together. Retain all new decisions,
message receipts and original instruction history.

## Core 0.4.68

After migration 070, apply `071_approval_preview_projects` with Approval
0.2.6 and Artifacts 0.3.4. Verify the checksum `approval_preview_projects_v1`,
one primary key on the approval ID and cascading deletion from the
question. The project ID deliberately has no cascading foreign key. A
removed project must never turn a private project folder into a task-only
folder. Earlier links in question history retain their ownership checks.

The migration creates an empty table. It never assigns existing folders.
Confirm the exact project for a task-only folder in Artifacts. Repeat
initialization on a restored copy and verify both the project link and the
original page digests. During rollback, keep the table and disable access
to approval previews until a matching application and component set is
running. Earlier readers cannot enforce these new project associations.

## Core 0.4.69

`scripts/database-schema.js` is the ordered registry for startup and setup.
Jenkins checks the runtime files and replays migrations on a restored copy.
Keep the legacy ordering, including final notification reconciliation.

| Migration | What to verify |
| --- | --- |
| 072 | Source dates, folder ID and active branch are optional. Confirm existing private browser sessions use `chatgpt-web` and retain their original IDs. |
| 073 | Folder parents belong to one account. Repeating imports keeps task assignments intact. |
| 074 | Automatic decision policies start disabled. Check the owner key, threshold constraint, default version and audit history. |

On rollback, pause imports and automatic answers. Keep the added records,
source timestamps, decisions and message receipts for a compatible release.

## Core 0.4.70

No new migration is required. The bootstrap registry reads 73 repeatable
table, index and column statements from nine existing files in `drizzle/`.
Keep those files in the deployment package. A missing file, an unexpected
statement count or unsupported syntax stops setup. Add new schema changes
in a new migration and keep historical SQL and receipt names intact.

Jenkins checks the original statement boundaries, content and order for
both startup and setup. The order differs for sync receipts and plugin
binding. Triggers and one-time updates retain their separate execution paths.

## 076 Web plugin pairings

The ChatGPT userscript v1.2.0 uses
[web plugin pairing](protocol-connections.md#web-plugin-pairing).
`drizzle/076_web_plugin_pairings.sql` adds a pending request table and
expiry index. The registry in `scripts/database-schema.js` applies it
after `075_rule_change_scope` and before the final notification reconciliation.
The ledger records `076_web_plugin_pairings` with checksum
`web_plugin_pairings_v1`. Existing import tokens, device settings,
conversation mappings and receipts need no conversion.

On Jenkins, check a fresh database and a restored upgrade. Repeat setup,
verify the single ledger entry and check that an existing import token
still appears with its original metadata. Verify the
[pairing columns](data-model.md#browser-conversation-imports) and the
cascading foreign key to `web_sessions`. Signing out before the claim
must cancel it. Two concurrent claims must activate only one credential.

For rollback, stop new pairings and retain the table and ledger entry.
Activated credentials use the existing import token table. Owners can
still revoke them through the ChatGPT import settings API.
