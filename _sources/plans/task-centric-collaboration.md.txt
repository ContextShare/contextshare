# Task-centric agent collaboration

**Design decisions, December 12, 2026. Not a release announcement.** This is
the target for new work. See the [session lifecycle](../session-lifecycle.md)
for the current implementation. The migration order below is proposed; this
document does not authorize changing existing records or revoking credentials.

The [minimal core roadmap](minimal-core-roadmap.md) sets the current scope and
updates the proposed delivery order below. Cross-device continuation remains
in scope; cross-device orchestration is deferred.

PCP coordinates agents through tasks, shared knowledge, delegation and progress
tracking. External runtimes execute the work. A task owns the objective; each
session records one agent's independent execution. Sharing context never grants
permission to append to another session.

## How work starts

| Action | Session | Task |
| --- | --- | --- |
| Reopen the same native thread on its original device | Reuse the original session, even after a long absence | Keep its current assignment |
| Continue on a different device or with a different agent | Start a fresh native thread and record the source relationship | Join the same task by default |
| Explicitly join work by task ID or task launch prompt | Register a new thread once | Join the selected authorized task |
| Delegate to a spawned subagent | Record a separate child session | Automatically create one dedicated subtask under the delegating session's task |
| Start unrelated work without selecting a task | Register a new thread once | Create a child of the configured repository parent, otherwise a standalone task |

An explicit fork can start a distinct subtask. A continuation is not a spawn.
Neither copies inherited history into the new transcript. Retry of the same
launch must not duplicate sessions, tasks or messages. Similarity can suggest
consolidation, never authorize it. Local launch is distinct from remote execution.

## Delegation and completion

Example: a coordinator delegates schema work and UI work. Each worker gets its
own session and subtask. When the schema assignment is done, the coordinator
automatically archives the schema subtask it created. The UI task, coordinator
and any manually created review task stay active.

Keep three facts separate: which session spawned a worker, who created its
task, and where that task is now. The existing `session_spawns` relationship
records lineage; neither lineage nor `tasks.parent_id` proves task creation.

Implementation requirements for the first end-to-end test:

1. Record the creating parent session and delegated task identity at creation.
   Resolve child-first registrations without guessing from titles or creating
   a second task when the parent registers. Preserve nested spawn history.
2. On a positive assignment-completed signal, the **creating parent agent**
   automatically archives its delegated child task and its subtree. A turn
   ending, lease expiry, disconnect, cancellation or failure is not completion.
3. Check creator, current parent relationship, owner and assignment identity
   on the server. Do not auto-archive pre-existing, manually created, moved
   out or unrelated tasks. If provenance is unresolved, leave the task open.
4. Audit the completion. Retrying the same completion must not archive a task
   again after new work reopens it. Never propagate completion upward.

## Identity and synchronization

- Every coding session belongs to exactly one task and binds permanently to one
  device, coding agent and native thread ID. Changing models updates metadata.
  Concurrent independent threads are unlimited. Keep one active writer lease
  per session to fence competing processes on the same device.
- A device is an execution environment, not a plugin installation. Separate OS,
  WSL, VM and persistent container environments have distinct identities. An
  ephemeral container uses its persistent workspace identity. SSH uses the
  remote environment. Group devices by host for resource discovery.
- Reject new attempts to register a copied native ID for the same agent on
  another device within an account. Require a fresh native ID. Existing copies
  retain separate IDs and history pending reviewed deduplication. An owner can
  recover the original device identity after verification and revocation of
  old credentials. A lost device does not make its sessions transferable.
- Only connected, authorized devices record coding sessions. Retire legacy
  temporary session links, standalone session tokens (including read-only
  handoff links), alternate-device upload grants and manual transcript upload
  paths. Preserve authenticated in-account context reads and device enrollment.
  A launch prompt identifies work; it is not a bearer credential.
- Retry offline uploads with stable message IDs and original event times.
  Distinguish verified sync receipts from presence. Preserve audited corrections
  and original identity. Disconnecting a device revokes access, not history.

## Task organization

- Categories contain task trees. Projects remain reusable repository tags.
  Parents may contain sessions, subtasks or both. Warn on empty leaves and
  retain them for reuse or owner confirmation. Never prune empty ancestors.
- Suggest subdivision above three directly attached, non-archived sessions per
  device per task, including idle sessions. This is not a concurrency limit.
- When a sole session's objective evolves, rename the task in place. Only an
  agent-generated, single-session task may be renamed automatically. Ask before
  changing a human title or a shared task's title.
- Agents may reassign diverging work within a configurable scope, defaulting
  to the same project. Require approval across authorization boundaries and for
  consolidation. Audit moves and support reversal. Revoke old context reads on
  reassignment; preserve already recorded references. Never detach to no task.
- A category change moves the entire task subtree, detaching a nested task from
  its former parent. Warn about inherited context changes. Leave siblings alone.
- Delete and complete both mean recursive archival of the task, descendants and
  sessions. Preserve relationships and history. New user, assistant or tool
  execution after archival restores just that session, its task and ancestors.
  Compare original event time, not ingestion time. Heartbeats, reconnects and
  late uploads of old events do not restore anything.

## Shared knowledge and retrieval

Every session participates. Within the authorized scope, agents can read full
conversation and execution history, tool calls, results, diffs and artifacts.
Store transcripts, calls, results and diffs centrally; deduplicate large objects
by content hash in separate storage. Authorize every object read independently.

Agents maintain versioned task knowledge with event times and source references.
Changes to goals, requirements and decisions require explicit user instructions.
Prefer the newer instruction by original event time, not import or indexing time.
Keep proposals distinct. Publish significant changes immediately, consolidate
progress periodically and update before compaction or closure. Deliver critical
changes at the next supported execution checkpoint, routine changes at the next
turn, and refresh on compaction and resume.

1. Resolve owner and device permissions first. Default to task scope including
   same-task sessions, ancestors, project references, repositories, current
   host/device and attached resources. Discover siblings through the common
   parent's policy. Aggregate descendant progress, decisions and blockers.
   Ask before expanding access to unrelated resources. A host alias match is
   not permission to read its configuration.
2. Traverse authorized relationships with cycle protection. Keep critical
   ancestor goals and constraints at full priority. Weight other context by
   distance, exact entity matches, project and environment relevance and event
   freshness. Downrank archived execution history, not structured decisions.
3. Extend [search](../scoped-search.md) beyond session documents. Combine
   OpenSearch BM25 and optional local embeddings with rank fusion. Keep keyword
   retrieval usable without the model. Inject a compact initial brief; fetch
   details on demand. Recheck access before returning results, including after
   task moves. Do not record injected context as new execution history.

## Credentials are separate

Keep ordinary PCP data in plaintext for indexing. Replace Wild, Strict and
Locked modes with faithful recording and automatic credential redaction for new
content. Do not rewrite historical transcripts. Historical content may still
contain secrets; account for that risk before expanding retrieval access.

Each project can reference an independent encrypted vault through a plugin.
Projects on the task and its ancestors determine what an agent may **request**.
No task membership, reassignment, delegation or context grant authorizes use.
Require a separate user approval in PCP, similar to device binding, scoped to
the requesting session, device, agent, project, parameter, operations and expiry.
Allow revocation. Distinguish read, write, view history, restore and delete.
Keep encrypted per-parameter versions, actor, timestamp, reason and audit history
in the vault. Restoration creates a new revision. Keep values out of PCP
transcripts, indexes, prompts and logs. The vault is a separate service project.

## Proposed delivery order

1. **Demonstrate delegation in Codex.** Test a parent, two workers and a
   pre-existing task. Verify child-first registration, launch retries, creator
   checks, selective completion, late events and reopening. Verify in the board
   and agent tree, not just API responses.
2. **Enforce identity and retire legacy access.** First inventory unbound and
   duplicate sessions, multi-device grants, clients and historical resume tasks.
   Dry-run on a backup, verify rollback and get approval for data changes.
   Preserve IDs, transcript ordering and task links. Do not silently deduplicate
   or infer ownership. Support reconnect and offline replay before cutover.
   Remove old UI, API, adapter and documentation paths together. Test rejection
   of legacy writes and copied IDs, and same-task continuation with fresh IDs.
3. **Prove shared context.** Verify that independent sessions see a changed
   requirement and relevant host information, cannot write each other's logs,
   and lose access after reassignment. Exercise model downtime and archived
   context. Extend the contract to Claude Code and OpenCode after Codex.
4. **Extend storage and integrations.** Validate offline artifact retrieval and
   vault authorization separately. Keep chat and broker identities distinct
   from coding threads. Defer cross-owner collaboration, workspace snapshots,
   remote scheduling and infrastructure execution to separate work.
