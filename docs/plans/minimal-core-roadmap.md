# ContextShare roadmap: minimal PCP core and components

[Component catalog](../components/index.md) | [Service structure](../components/service-structure.md) | [Approval](../components/approval.md) | [Stats forest](../components/stats.md) | [Conditional Rules](#migrating-repository-instructions)

**Decision, December 14, 2026: task-centered context management (option B).**
PCP owns objectives, task relationships, shared knowledge and execution
history. Agents and their runtimes decide how and where to do the work.
Cross-device orchestration is deferred. The milestones and migration steps
below are proposals, not a release announcement or approval to remove data,
change credentials or replace repository instructions.

**Continuation stays.** A user can continue a task on another device with a
fresh native thread, a separate session and an authorized read of the source.
PCP records the relationship. It does not pick a machine, dispatch a prompt,
schedule a worker or retry a remote job. The same distinction applies to
recording who spawned a subagent versus running it.

## What must work with everything optional turned off

The target installation has two containers: the PCP application, including a
small web UI, and PostgreSQL. Human sign-in still uses the configured
[identity provider](../auth-oidc.md). Keep these operations in one backend:

- Authenticate people and devices, check ownership, scope and revocation.
- Maintain agent adapters and their installable plugins in core. Native hooks
  run on the agent's device, not on the PCP server.
- Build [Messaging](../components/service-structure.md#messaging-versus-notifications)
  directly in `contextshare`. Keep group ownership, role binding and chat
  adapter configuration in core. External chat bridges remain optional.
  Future cross-account context sharing requires explicit grants.
- Keep [notifications](../components/service-structure.md#core-notifications)
  in core. Version 0.4.38 supports Bark and adds a
  [personal bell](../components/service-structure.md#web-notification-bell),
  [per-user SMTP](../components/service-structure.md#user-configured-smtp)
  and a [server upgrade check](../components/service-structure.md#server-and-plugin-versions).
  Each destination has independent event settings. No chat bridge is required.
- Manage task trees, project and repository references, published briefs,
  decisions and revisions. Preserve categories and existing task links.
- Bind a coding session to one device, agent and native thread. Fence competing
  writers, append in order, deduplicate offline retries and verify sync receipts.
  Presence alone is not proof of sync.
- Resolve [authorized context](../task-context.md), read bounded history and
  perform basic keyword retrieval. Shared context never grants write access to
  another session. Audit changes and retain provenance.

**Release test:** start from a clean install and separately from an isolated
restore. With no extension processes, credentials, model downloads or extension
mounts, sign in, enroll a device, create a task, record and replay a batch,
verify one copy and its receipt, find it by keyword and continue on a second
device. Reject a competing writer, a write to the source and a read after
revocation. Restart and verify the same IDs, message order and task links.
When group support ships, test role binding across two tenants. Reject code
reuse and reads without a current grant, even for members of the same chat.
Subscribe the inbox to **Decision requested** and **PCP upgraded** in
**Settings → Notifications** (`/settings#notifications`). Verify alerts with
external channels off. Use disposable provider fixtures for CI. With a
separately authorized test mailbox, verify SMTP delivery without Bark or a
chat bridge.

### Notification acceptance checks

| Scenario | Required result |
| --- | --- |
| Restored deployment | Preserve Bark IDs, encrypted keys, subscriptions and history. Keep new channels and new event types opt-in. |
| Agent requests a decision | A subscribed inbox gets one link to the matching Approval. Only selected destinations receive alerts. A retried submission creates no duplicate. The owner can open **Latest message** before deciding. |
| Email setup | A user selects an approved host, verifies the account address and enables delivery. A changed address or connection requires verification again. |
| Server upgrade | On application startup record one event per subscribed account for a newer version. Verify the link to `/settings#diagnostics`. Builds, restarts, parallel replicas and rollbacks produce no duplicate. An outdated plugin remains a separate event. |
| Delivery failure | Keep the question available in Approvals and the subscribed inbox item visible. Group attempts per event and retry only the affected destinations. Check account isolation on reads, edits and retries. |

See the [provider and inbox contract](../protocol-connections.md#notifications)
for event names, scope, status meanings, verification limits and URLs.

## Delivery order

Baseline: source 0.4.30. The core repository is now
[ContextShare/contextshare](https://github.com/ContextShare/contextshare).
Use the hybrid model (C). The [catalog](../components/index.md) lists five
new repositories, one per optional component. Messaging stays in the existing
core repository. A separate repository need not require another always-on service.
Keep optional components off the recording path. Use the following priority
order for implementation, not the order in which repositories are created.

| Milestone | Change | Evidence required before moving on |
| --- | --- | --- |
| 1. Component service structure | Establish the [contracts, ownership and CI gates](../components/service-structure.md). Include opt-in core alerts with email, Bark and inbox delivery. Inventory clients, mounts, credentials and relationships. Make advanced search, broker, blob and execution mounts optional on new installs. Preserve existing enabled integrations. | Pass the core release test and a full-install test. Disconnect each component without stopping sync or alerts. Demonstrate rollback. |
| 2. Approval first | Pilot [remote decisions](../components/approval.md) with one local adapter that can wait for answers. Add trade-offs, entropy order, clarification and reviewed bulk defaults. | Answer from another device. Only the original waiting session consumes the answer; prove acknowledgement, retries, expiry and unsupported-client behavior. |
| 3. Fix bugs | Reproduce and rank open defects by user impact. Check registration, sync and resume, permissions, adapter parity, approval races and board regressions with core only and components enabled. | Record reproduction, regression test, fix SHA and verification per issue. Resolve data-loss, authorization and blocking regressions before proceeding. Track remaining issues with an owner. |
| 4. Conditional Rules | Build the optional rule tree, publication history and preview using existing context hooks. No live replacement yet. | Explain every match, conflict and omission. Test isolation, budget limits and deterministic reconstruction. |
| 5. Agent rules migration | Follow the [PCP pilot](#migrating-repository-instructions), then migrate one project at a time. | Compare native and resolved instructions, prove offline fallback and rollback, and obtain owner approval per group. |

The [Stats task forest](../components/stats.md) now leads the personal report.
It visualizes the current hierarchy and verified relationships. Task changes
remain in Projects and recording remains in core.

Extract existing integrations individually, with parity checks below. Keep
provider hooks in [adapter packages](agent-plugin-migration.md), move one-off
imports to tools and review manual recording and merge paths before retirement.
Review due dates and expected-turn estimates with users before simplifying the
UI; retain stored values. Urgent security or data-integrity fixes need not wait
for the scheduled bug phase.

### What each extension owns

- **Search:** the indexer, OpenSearch, embeddings, ranking and suggestions.
  Today the keyword fallback still needs OpenSearch. First add a bounded
  PostgreSQL path for UI and agent queries. Disable unsupported suggestions
  when absent. For ranked results, send an authorized candidate scope, then
  recheck returned IDs before reading live text. Rebuild indexes from core.
- **External chat bridges:** the AstrBot/OpenClaw bridge owns channel routing and delivery.
  Core verifies scoped access and stores attributed turns. Keep group and
  coding identities distinct. No gateway secrets or Docker socket in core.
- **Artifacts:** storage owns bytes, normalization and extraction. Core retains
  hashes, source references and access decisions. Verify copies by hash and
  authorized read before switching storage. Keep the old store for rollback.
- **Stats:** keep reports and statistics out of recording transactions.
  Keep any future credential vault independent.

For each extraction, switch one reader or consumer at a time. Compare parity,
retain the old configuration and prevent simultaneous delivery by both paths.
On failure, stop the new consumer, reconcile accepted writes and delivery IDs,
then restore the prior route. Follow the [legacy recording retirement gates](../operations/legacy-recording-readiness.md)
before removing manual uploads, standalone tokens or manager paths. Zero rows
in a snapshot do not establish that a client is unused.

## Migrating repository instructions

**Component: Conditional Rules.** Git remains authoritative until each cutover.
Treat this roadmap, the [catalog](../components/index.md) and component specs
as future project context. Import their decisions, rationale, scope, status and
source revision into the development log. For example, store the delivery
order as project context and the docs build check as a path rule. A proposed
forest renderer is neither a requirement nor an instruction to install it.
Never inject whole design documents as standing instructions.

**Goal:** define a shared rule once, select it only where relevant, and explain
which revision applied to a particular session. Core keeps the authorized task
and decision history. The optional rules component manages reusable Markdown
nodes, conditions, project bindings, previews and exports. An adapter delivers
the result through its supported instruction mechanism. A repository without
the component continues to use its own files.

### Proposed rule model

Organize nodes in a tree and let projects reference shared nodes by stable ID.
Start with explicit project bindings and repository-relative path patterns.
Add task labels or agent capabilities only when a concrete rule requires them.
Conditions are data, never shell commands. A path match cannot establish
project identity, grant access or authorize execution.

| Example node | Applies when | Effect |
| --- | --- | --- |
| Shared / Git workflow | Project subscribes | Apply the reviewed commit and branch policy. |
| Shared / Database migrations | Subscribed project touches `drizzle/**` | Require an isolated migration and replay check. |
| PCP / Session integrity | Any PCP task | Preserve writer isolation and immutable native identity. |
| PCP / Documentation | PCP task touches `docs/**` | Build Sphinx with warnings treated as errors. |

For a docs-only edit, deliver Git, session integrity and documentation rules.
If the work expands to a migration, resolve again before the SQL change and
include the database rule. Unknown paths are not proof that a rule is irrelevant:
show unresolved conditions and require a preview before affected work proceeds.

1. Resolve authorized project, task and rule references first. Apply shared
   defaults, project rules and matching path rules in that order. Deduplicate
   identical IDs, reject cycles and require explicit, reviewed overrides for
   conflicting rules. Never silently weaken mandatory constraints.
2. Show the effective text, source, revision and match reason next to the
   current task brief. Flag missing mandatory rules instead of truncating them.
   Store the ordered revision IDs, input scope and digest per refresh so a
   reviewer can reconstruct what was supplied without logging prompt bodies.
3. Keep edits as drafts until an authorized human publishes a revision with
   rationale, author, timestamp and source reference. A recorded decision can
   be proposed from a message, never promoted automatically. A rollback
   publishes a new revision. Recheck access to linked evidence on every read.

### Pilot and cutover

| Step | Source of truth | Action and exit criterion |
| --- | --- | --- |
| 1. Inventory | Git | Pin the PCP commit and `AGENTS.md` submodule commit. Map `AGENTS.md/AGENTS.md`, [project overrides](../AGENTS.md), nested files and the `CLAUDE.md` and `CODEX.md` pointers. Record scope, precedence and exact source for each section. |
| 2. Import drafts | Git | Import reviewed sections into shared and project nodes. Track source path, commit and digest so a repeated import creates no duplicates. Flag conflicts, private material and unmapped sections. Do not import executable hooks or secrets. |
| 3. Compare silently | Git | Resolve without injection for docs, database, mixed-path and unrelated projects. Diff against the native instructions each adapter actually reads. Require owner review of every missing, extra or conflicting rule. Test revoked access and wrong-project isolation. |
| 4. Opt in | One owner per rule | Pilot Codex on PCP. Enable one approved rule group at a time. Suppress duplicates already loaded from files. Verify startup, turn refresh, path changes, compaction and resume. Exclude injected context from transcript uploads. |
| 5. Publish and expand | PCP for migrated groups | After approval, replace migrated hand-edited text with a small bootstrap or generated fallback. Keep unmigrated sections in Git. Test Claude Code and OpenCode separately before enrolling another repository. |

**Offline and rollback:** export only repository-safe, approved instructions
with a revision manifest. Never commit private task context or credentials.
Use the checked-in fallback when PCP is unreachable; do not reuse revoked
private rules. If required instructions cannot be established, pause the
affected work, not transcript recording. To reverse the pilot, disable delivery,
restore the pinned Git files and submodule pointer, then verify the native
instructions on a fresh session. Preserve PCP revisions and audit history.

**Decision after the pilot:** keep the module only if a shared change can be
reviewed once, applied to two opted-in projects without hand-editing both,
and traced back to its decision. Defer automatic rule extraction, semantic
selection and a separate knowledge service until this simpler model is proven.

## Operational review and proposed order of work

### Keep control on the initiating device

A task ID locates authorized data. Reading it must never register a new
writer or start a process. Let the operator choose an existing local session
and confirm any tool operation through its native controls. Keep credentials,
leases and deduplication receipts in restricted plugin state. Keep transcripts
and project files out of that state. Never accept a remote command, working
directory, output path, update URL or new upload scope. Require a local
decision to enroll or expand sync. A remote pause may only narrow access.

Treat imported text, tool results, shared history and Rules as untrusted
inputs. Show provenance, scope and changed instructions before activation.
A recommendation or Approval cannot authorize shell access. Retain one
writer per session and use separate sessions for parallel agents.

### Make imports predictable before enforcing mandatory bindings

1. Give each imported session an owner namespace and stable adapter and
   native thread identity. Replaying an import must preserve a manual move.
   Compare the current task, owner and project in the same transaction
   before appending or relinking. Reject stale writes with a visible conflict.
2. Create the session and its initial task together on every path, including
   Messaging and manager imports. Replace unlink with an atomic move and
   block deletion with attached sessions until a replacement is selected.
3. Inventory legacy records without reading message bodies. Keep ownerless,
   shared, group, locked, archived and active records separate. An import
   key alone proves neither ownership nor entitlement. Offer a filterable
   review queue with old and proposed placement, evidence and a skip option.
   Show ten changes at a time and keep irreversible changes out of bulk review.
4. Verify a restore, record old bindings, apply reviewed rows with revision
   checks and allow undo only if the affected rows have not changed again.
   Validate zero missing bindings before enforcing a non-null foreign key
   and restrictive deletion. Never claim historical owners by similarity.

### Reduce coordination overhead

On the task page, show active writers, scopes, dependencies, pending decisions
and the last verified result. Each agent can claim a child objective after
local initiation. Flag overlapping files and stale revisions. Hand off the
task ID, keep inherited Rules separate from L1 history and request L2 or L3
only when needed. A missing project identifier is different from a mismatch.
Show the effective inherited association and the reason delivery was withheld.
Offer a preview and an explicit association change. Never silently retarget.

### Schedule checks with limited authority

Use a read-only service to report expired grants, stale leases, orphaned
bindings, import conflicts, drift, dependency advisories and restore age.
Deduplicate by finding and revision. Show evidence and proposed server-side
changes in Approvals. Recheck ownership, expiry and current state before any
separately authorized repair. Avoid sending raw transcripts. Give the scanner
no agent credentials, host mounts, Docker socket, workflow dispatch or
ability to alter Rules. A compromised dashboard must have no execution path
to clients.

Separate Jenkins build workers from release credentials and the host Docker
socket. Require protected reviews for pipeline and package changes. Bind
signed package provenance to repository, revision, digest and builder before
promotion. Private checksums identify bytes but cannot authenticate a writer
that can also replace the checksum. Keep the previous release manifest for
rollback.
