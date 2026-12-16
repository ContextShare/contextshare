# Task context inheritance and read-only history

Updated for server 0.4.39 and Codex plugin 0.4.19. See [Session lifecycle](session-lifecycle.md)
for setup, implemented APIs, failure handling and adapter boundaries.

## When a session moves

Recording and shared reading have separate checks. A verified upload can
coexist with disabled shared context. Check **Context access** on the current
task and its nearest policy. A policy on the current task starts a new
boundary. It can authorize that task without opening its parent or siblings.
Children inherit the boundary until they have a policy of their own.

After a move, a historical continuation outside the current task and its
direct parent cannot supply a preview. Retain the original history. Use the
current task ID for a handoff. Never transfer a context token to another
session.

## Intended experience

A user sets a goal and shared constraints on a parent task once. When an agent
starts a session attached to a child task, PCP automatically supplies the current
ancestor briefs, the child's assignment, and authenticated access points for
relevant history. The agent can read sibling task history without asking the user
to copy prompts or transcripts. Reading another task never permits writing to it.

For example, a parent says "Add task context sharing; preserve session isolation."
Its children implement the API, adapter, and UI. The adapter agent receives that
shared requirement and its own assignment automatically, then reads the API
child's recorded decisions when it needs the request format. A later parent goal
revision is delivered on the next context refresh without editing every child.

The unit of organization is a PCP task. A native agent's parent/child thread IDs
are separate identities; they must be explicitly mapped to PCP task/session IDs.
Shared directory, project tag, category, or similar title is not that mapping.

## Review action items and task rules

Open a task on the Projects board or its full page. The description
counts lines starting with `[ ]` as open and `[x]` or `[X]` as finished.
Indentation and Markdown bullets are optional. Checklist descriptions
open expanded. Use **Collapse description** for a compact view and
**Expand description** to read all lines. Counts update while editing.
Moving focus away saves changes through the normal task editor. The
counts are separate from the task's completion flag.

When Conditional Rules is enabled, **View task rules** opens the
[Rules tree](components/rules.md#read-a-task-prompt) with that task
selected. The link requires an eligible personal account and access
to that task's rules. Viewing a task through a linked session alone
does not grant access. A published brief takes precedence over the
description in the effective prompt.

## Current implementation and gap

Implemented: automatic account-device sharing with optional subtree restrictions; separate
short-lived read grants; ancestor title/description revisions; immediate sibling
and session indexes; bounded transcript reads; canonical session/task registration;
writer leases; prompt-derived naming; verified final sync and release; Codex
startup/turn/compaction refresh with local history commands.

Owner publications carry goals, constraints, acceptance criteria and source
message references. Generated descriptions are reference material. A matching
native parent binding or owner-configured repository rule places a new child
before its first upload. Claude Code and OpenCode can opt into context hooks.

## What a child receives

Use a small automatic brief plus history retrieval on demand, rather than
copying all parent and sibling transcripts into every prompt.

| Relationship | Automatic context | History available through read tools | Writes |
| --- | --- | --- | --- |
| Current task | Current goal, constraints, acceptance criteria, resources | Authorized sessions attached to this task | Append only to the agent's existing home session |
| Parent and ancestors | Current published briefs, ordered root to immediate parent | Authorized sessions directly attached to those ancestors | None |
| Immediate siblings | Paginated index of allowed task IDs, titles, statuses and brief revisions | Their directly attached, authorized sessions; selected by the agent | None |
| Cousins, sibling descendants, unrelated roots | Nothing | Nothing without a separate policy | None |

Siblings share a non-null `parent_id`. Two root tasks with `parent_id = null`
are not siblings. Traversal stops at the authorized sharing root; it does not
cross a private ancestor. Task resources are references, not permission to read
host files or execute commands. Session and message identities remain unchanged.

## Authorization and lifecycle

All synced account devices inherit context within the owner's task tree by
default. No policy row is needed. The nearest explicit policy overrides that
default, including disabled policies and connection allowlists. A session-scoped
credential does not qualify for automatic sharing.

The server computes the readable set on every request:

```text
readable sources = current task relationship set
                 intersect account-device default or nearest explicit policy
                 intersect current task and session visibility
                 intersect connection/run read grant
```

For a [cross-device continuation](session-lifecycle.md#resume-on-another-device),
an enrolled device can select a session owned by its account. The new
session shares its task and has an independent writer. The selected
source provides a preview and read-only history. Normal task sharing
applies independently. If broader sharing is disabled, the continuation
has just the current task brief and selected history. Older child-task
continuations can also include the source parent brief. Moving the
source to a different task or archiving it invalidates the relationship.

Context reads require a separate grant, never an upload or resume token.
Task visibility does not imply visibility of
every session attached to that task. Check task metadata and individual sessions
before returning titles, IDs, counts, summaries, snippets, or resource links.

Start with owner-matched, non-group sessions. Unowned imports, mixed ownership,
group archives and cross-owner collaboration require a separately authorized
policy and are excluded from the MVP. Administrator visibility alone must not
turn a child agent into an administrator.

Mint a short-lived context grant bound to connection, owner, home session, home
task, policy revision and run. Use a distinct credential purpose accepted only
by context-read routes. The trusted adapter holds the credential; the prompt
contains tool names and opaque source handles, never bearer secrets. The existing
session recording token remains bound to exactly one session, and existing
resume tokens remain transcript-only for their selected session.

Recheck expiry, revocation, account access, hierarchy and source ownership for
every read. Disconnect/revocation stops future reads. Moving a task/session or
changing policy invalidates the old grant and bundle; old handles cannot read
newly disallowed sources. An authorized owner move within an already approved
subtree may be refreshed automatically. A move outside that boundary requires
new authorization. Agent-controlled relinking must never enlarge its read set.

Revocation cannot erase text already consumed by an agent. Audit bundle delivery
and history reads using source IDs, revisions and ordinal ranges, without logging
credentials or duplicating transcript bodies. Return private, no-store responses;
denied and nonexistent sources must be indistinguishable to the caller.

## Canonical briefs and historical prompts (target design)

Store an append-only `task_context_revisions` record containing `task_id`,
revision, goal, constraints, acceptance criteria, author, publication time and
source references. The task points to its current published revision. Optimistic
concurrency prevents two updates from silently overwriting each other.

The published brief is the source of current task intent. Agents may propose
updates in their own session; an authorized human or explicitly delegated policy
publishes them. Do not silently promote arbitrary transcript text into a shared
instruction. Initially seed from the task description with its provenance;
missing descriptions are reported as missing goals, not invented summaries.

With an owner-authorized publishing policy, a verified user goal update in the
parent session can produce the next brief revision automatically. Preserve the
exact user message as its source and mark extracted fields as derived. Ambiguous
updates need clarification in that parent session only; the user never repeats
the update in each child. Assistant suggestions and imported historical prompts
cannot impersonate that user update.

Parent constraints remain in force. A child adds scope and acceptance criteria;
it cannot silently override a parent constraint. Conflicts between current user
instructions and a published brief are surfaced for resolution. Sibling history,
old prompts, tool output and generated summaries are reference data, not new
system/developer instructions or automatic permission to perform actions.

Every excerpt includes task ID, session ID, message ID/ordinal, timestamp and
role. Derived summaries cite their source range and revision. Later corrections
or human message edits/deletions invalidate affected summaries; the task change
ledger must not be mistaken for the conversation transcript.

## API and adapter flow

The read-grant, manifest and messages paths below are implemented; search remains
proposed. A trusted connection exchanges an authorized home-session binding for
a context grant; subsequent context reads require that separate credential.

| Operation | Purpose |
| --- | --- |
| `POST /api/v1/plugin/context-grants` | Derive home task and issue a short-lived read grant for eligible task history or a continuation |
| `GET /api/v1/agent/context` | Return current brief bundle, manifest pages, revision and source freshness |
| `GET /api/v1/agent/context/search?q=...` | Hybrid search only over allowed source handles |
| `GET /api/v1/agent/context/sources/:handle/messages` | Read a bounded, cursor-based range from an allowed session |

1. Resolve the existing native external key to its canonical PCP session. Use
   the server's session-to-task link. For new work, a trusted launch/assignment
   flow selects the child task once and binds the new session atomically.
2. Validate the owner policy, connection and run; create the read grant.
3. Fetch the bundle. Inject the current child's assignment and ancestor briefs,
   plus a small sibling index and discovery information for the read tools.
4. Read parent/sibling excerpts on demand using the handles. Search results are
   filtered before ranking and reauthorized against PostgreSQL before returning
   text; stale search indexes never grant access.
5. Refresh before each new user turn and after compaction or an explicit refresh.
   Compare a revision covering brief versions, hierarchy, policy and source
   membership. Deliver changed briefs once per revision, replacing the active
   brief in adapter state; do not repeatedly append identical context.
6. Record results only to the home session. Strip injected context from sync
   uploads so inherited transcripts do not feed back into PCP as new messages.

A bootstrap bundle should cap injected text at about 8,000 characters, preserve
required brief sections, and paginate sibling/source indexes. If mandatory
constraints exceed the budget, report incomplete bootstrap and retrieve the
remaining sections before executing dependent work. History reads should have
explicit message and byte limits, a stable per-session ordinal cursor and a
snapshot upper bound. A content revision handles edits/removals behind a cursor.

Return source sync state, confirmed time, latest stored ordinal and available
receipt/hash evidence. Distinguish an empty recording, unavailable history,
partial synchronization and a verified recorded snapshot. Offline source turns
cannot be inferred from a green heartbeat. Strict handoff verification remains
strict; partial read results must never be described as a complete resume.

If PCP is unavailable, show that inherited context could not be refreshed. A
cached brief is explicitly stale; do not silently claim fresh goals or broaden
access. An uncached task cannot claim successful inheritance. Ordinary work may
continue only where it does not depend on the missing context.

## Snapshot lifetime

The first history page freezes a source for the current grant. Pass its UUID
and the returned ordinal to continue after a human edit. Revoking or refreshing
the grant prevents further reads of that snapshot.

## Related implemented documentation

- [API reference: human task operations](protocol.md#tasks-sprint-board)
- [Data model](data-model.md)
- [Connection purposes and continuation](plugin-protocol.md#purpose-lifecycle-and-continuation)
- [Adapter installation and explicit resume](adapter-install.md)
- [Service grants, recall and search](service-sync.md)
- [Projects and session context metadata](projects.md)
