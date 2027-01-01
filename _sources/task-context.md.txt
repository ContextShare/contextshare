# Task context inheritance and read-only history

Updated for server 0.4.40 and Codex plugin 0.4.20. See [Session lifecycle](session-lifecycle.md)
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
session. When reopening a previously verified thread, Codex keeps the
existing handoff selection. If the obsolete local expectation was removed
after a move, the original prompt in the recording cannot recreate it.
PCP checks the destination session before uploading any further turns.

## Rules and history

Rules work like an inherited AGENTS.md. Publish common instructions at the
root. A child can append a rule, then revise that addition without editing
the parent. The resolver orders applicable published revisions from root to
child when delivery is enabled. A sibling sees the same ancestor Rules and
its own additions. Reading a different task never imports that task’s Rules.

History includes task descriptions, prior edits and recorded sessions. A
known task ID can be read directly within the owner's authorized account.
Levels determine how much data to bring into a conversation.

The unit of organization is a PCP task. A native agent's parent/child thread IDs
are separate identities; they must be explicitly mapped to PCP task/session IDs.
Shared directory, project tag, category, or similar title is not that mapping.

## Grouping new tasks

An owner can [map labels to existing parent tasks](components/rules.md#group-new-tasks)
under **Rules → PCP global → Task grouping**. An eligible new task
inherits its parent's category. Its session stays on that new task.
A parent and its children can appear in each other's authorized L2 or
L3 results. Automatic L1 history stays on the current task. Grouping
creates no context grant and leaves access checks in force for every read.

For a new task outside a project, a Codex, Claude Code or OpenCode naming
prompt can offer the account's current labels. A title such as
`[Course notes] Outline the lecture` selects the mapped parent. The
server also recognizes `Course notes: Outline the lecture`, including
when the thread already has a title at registration. It never searches
the conversation for a match. A session with an explicit unknown label
stays ungrouped. Only an unlabeled session can use an optional default.

The server checks ownership, publication, delivery settings and the
chosen parent again when creating the task. An existing assignment,
a pending child session, a continuation or project evidence takes
precedence. Renaming a task or changing a mapping leaves earlier work
in place. Owners can still choose a root or parent directly on the board.

## Context feedback

Open **Stats → Remote context** to compare transferred bytes by session.
In **Compare sessions**, input tokens measure the model's workload across
the recording. ContextShare measures remote responses separately. Open
the size to see when the plugin acknowledged each read and what it
included in a prompt. The history contains measurements and optional
ratings without a copy of the text.

A supporting client returns a `retrieval_id` on an explicit read and can
include an ID in an automatic prompt. To rate the whole retrieval with
Codex 0.4.30, run the following command in the plugin directory.

```sh
node bin/pcp-context.mjs THREAD_ID --feedback RETRIEVAL_ID useful
```

Use `not_useful` for a read that did not help. Append the specific
`RULE_KEY` from that L1 selection to rate just one confirmed rule.
For Claude and OpenCode the equivalent suffix after the adapter and
native ID is `feedback RETRIEVAL_ID useful [RULE_KEY]`. A rating is
optional and final. The original writer must still be active. Keep
credentials and receipts out of task descriptions and handoffs.

During a refresh the client compares fingerprints of previously included
briefs, edits and session summaries. It sends only changes to the prompt.
A new session or a reset after compaction can restore the current selection.
Use the single task ID for handoff, keep the current decision and next
step in the brief and read older turns only as needed.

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

The task owner can use the history icon at the lower right of an existing
published brief to review earlier versions. Scroll up for newer versions
or down for older ones. Confirm **Apply** to publish a copy with the goal,
constraints, acceptance criteria and sources still available on the task.
Earlier versions stay available. Recovery sessions are read-only.

## Retrieval levels

| Request | Contents | When to use |
| --- | --- | --- |
| L1 | The current task, a short edit history and up to 12 same-task session summaries per page | Once at startup, after compaction or when its revision changes |
| L2 | Parent, immediate siblings and individually approved directional shortcuts | Look up a dependency or handoff |
| L3 | All other tasks in this root or sharing an owned active project, even across roots | Broaden discovery when L2 is insufficient |
| Task ID | The requested task's description, revisions, session handles and recent turns | Read a known task directly, regardless of root or project |

L2 and L3 list up to 50 entries per page. Tasks come first. Eligible
sessions in a shared project without an assigned task follow in L3's
`project_sessions` array. Open them using the session ID alone. Every
read rechecks project membership and returns only conversational turns. A task with zero eligible
sessions can still have a useful description. Use the returned `next_cursor` when available. An older client can use
`next_offset`.
A task detail page contains up to ten sessions and at most 64 KiB of JSON.
Use a session's `history_url` to read earlier conversational turns. Parent,
sibling and project histories stay out of automatic L1 delivery.
The first L1 page keeps the current session first, then lists newest sessions
by creation time. Editing an older session on a later page leaves the first
page unchanged. Use the returned offset to see that edit. Direct task pages
also use creation time and ID, so a heartbeat cannot move a session to a
page you already read. L1 pages after the first set `sessions_only`.
They omit the brief, edits and continuation transcript. They skip Rules
unless you explicitly include file paths. A manual lookup never replaces
the receipts recorded by an automatic refresh.

When this writer updates its own generated task title or summary, L1 keeps
its receipt. An explicit L1 read still includes the latest metadata. The
versions endpoint retains these generated edits. A manual change to the task,
a new publication or a visible change on another same-task session refreshes
L1. A Rules change can arrive independently.

For a same-task continuation, the first explicit handoff can send
`X-PCP-Verify-Continuation: 1` to compare `handoff_revision` with the
original full-source digest. Ordinary L1 checks use `preview_only` and
hash the source title, summary and five visible turns. Editing earlier
history updates the full digest without replaying the current preview.
The recorded history remains available through the session cursor.

The Codex watcher notices a compaction even when no new session starts.
The next successful prompt restores both the task and its Rules once.
Opening a task manually does not consume this refresh. A malformed reply
leaves both due for delivery. The transcript writer strips PCP hook blocks
before computing message hashes and deriving summaries. On upgrade the
watcher rechecks the projected message IDs against the server, even when
the file fingerprint matches. An older mixed prompt with the same role,
timestamp and text after removing injected PCP blocks is a sync conflict.
PCP preserves the recorded message for review and avoids a duplicate.

Only the first task detail page includes the description and four recent
version previews. Continue the session list using its own offset. To read
earlier edits, use `?versions=1` with a separate offset for pages of 12.
Select `?revision=ID` for the text after that change, `?revision=before:ID`
for an L1 edit's prior text, or `?revision=current` for the live description.
Long descriptions have their own `next_offset` in characters, up to 8,192
per response. An immutable revision ID keeps pages consistent while the
owner edits the current description.

### Task bridges

On the reader task, open the history panel and choose a source under a
different root. Review each direction separately in **Approvals**.
A bridge places the source in L2 for that exact reader. It never changes the
task tree, supplies instructions, grants writes or adds another owner. The
bulk recommendation button skips these decisions. Revoke a shortcut from
its review page. Approval being disabled pauses bridge discovery. Moving a
task or changing a policy on its path invalidates the link. A known ID or
an L3 project match can still reach independently eligible history.

### Using the plugin

Use the command and current thread ID supplied by the hook. Replace the
sample IDs below. Use the returned cursor verbatim for another page.

```sh
node pcp-context.mjs THREAD_ID --level L1
node pcp-context.mjs THREAD_ID --level L2
node pcp-context.mjs THREAD_ID --level L3 --cursor=NEXT_CURSOR
node pcp-context.mjs THREAD_ID --task TASK_ID --revision current --cursor=DESCRIPTION_CURSOR
node pcp-context.mjs THREAD_ID --task TASK_ID
node pcp-context.mjs THREAD_ID --task TASK_ID --versions
node pcp-context.mjs THREAD_ID --task TASK_ID --revision REVISION_ID
node pcp-context.mjs THREAD_ID SESSION_ID --task TASK_ID
node pcp-context.mjs THREAD_ID SESSION_ID 20 SNAPSHOT_ID --task TASK_ID
node pcp-context.mjs THREAD_ID SESSION_ID --snapshot SNAPSHOT_ID --ordinal 21 --offset 32768 --task TASK_ID
```

Repeat the same query with `--cursor=NEXT_CURSOR` for a stable position on
discovery, session-list, version-list or description pages. Use the exact
value from PCP and omit the numeric offset. A partial description can be
continued from `task.description_cursor`. Restart the description or select
an immutable revision if PCP reports that it changed. L1 and individual
transcripts keep their existing numeric offsets and snapshot parameters.

The optional Claude Code and OpenCode commands accept `level L2`,
`level L3`, `task TASK_ID`, `versions TASK_ID`, `revision TASK_ID REVISION_ID`
and `history SESSION_ID --task TASK_ID`. Append `--cursor=NEXT_CURSOR` to
list and detail commands when available. Otherwise add the returned offset after
the task or revision for another page. Use `level L1 --path docs/guide.md`
for a conditional selection. To continue a long turn use
`message SESSION_ID SNAPSHOT_ID ORDINAL OFFSET [--task TASK_ID]`.
Omit `--task` for a session in L3's `project_sessions`.

## Authorization and lifecycle

All synced account devices inherit context within the owner's task tree by
default. No policy row is needed. The nearest explicit policy overrides that
default, including disabled policies and connection allowlists. A session-scoped
credential does not qualify for automatic sharing.

Each lookup checks the live writer, owner, device and applicable policies
on both ends. A level or a task ID alone grants no access across accounts.
The same controls apply after search and before returning a transcript.
Archived and group sessions stay out of the index. Session-scoped credentials
cannot use global task lookup. An expired grant requires a fresh authorization. After verified L1 delivery,
a prompt can reuse a valid grant for the same writer and home binding. Each
check still reauthorizes at the server. This avoids an extra round trip and
keeps paged reads on their current snapshot while the grant remains valid.

Grant creation and L1 checks follow only the home path and same-task
membership, plus an explicitly selected continuation. The first broader
request records a separate membership digest. Later broad reads compare it
again. Changes to a sibling’s sessions cannot make an L1 check enumerate
that sibling or silently reset a pinned history snapshot. A home membership
or policy change still invalidates the grant immediately on the next check.

For a [cross-device continuation](session-lifecycle.md#resume-on-another-device),
an enrolled device can select a session owned by its account. The new
session shares its task and has an independent writer. The selected
source provides a preview and read-only history. Normal task sharing
applies independently. If broader sharing is disabled, the continuation
has just the current task brief and selected history. For older child-task
continuations, L1 returns only a parent binding with no preview. An
explicit compatibility manifest can include the source parent brief. Moving the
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

A trusted connection exchanges an authorized home-session binding for
a context grant; subsequent context reads require that separate credential.

| Operation | Purpose |
| --- | --- |
| `POST /api/v1/plugin/context-grants` | Derive home task and issue a short-lived read grant for eligible task history or a continuation |
| `GET /api/v1/agent/context?level=L1` | Fetch current-task history with independently validated Rules |
| `GET /api/v1/agent/context/tasks?level=L2` | List tasks on demand. Choose L2 or L3, with optional offset |
| `GET /api/v1/agent/context/tasks/:id` | Retrieve one eligible task by ID with session previews |
| `GET /api/v1/agent/context` | Compatibility manifest for older clients |
| `GET /api/v1/agent/context/search?q=...` | Hybrid search only over allowed source handles |
| `GET /api/v1/agent/context/sources/:handle/messages` | Read a bounded, cursor-based range from an allowed session |

1. Resolve the existing native external key to its canonical PCP session. Use
   the server's session-to-task link. For new work, a trusted launch/assignment
   flow selects the child task once and binds the new session atomically.
2. Validate the owner policy, connection and run. Create a read grant.
   Its `binding` names the home session, task and optional continuation.
   Match those IDs to the writer before a manual read. This saves an entire
   L1 request on a fresh grant.
3. Request L1 by query parameter or `X-PCP-Context-Level: L1`.
   The hook remembers two opaque digests alongside the private grant.
4. Request L2, L3, task detail, search or transcript pages when needed.
   Supply `task_id` on source reads to bind the session to a known task.
5. Refresh authorization on each prompt. Echo `X-PCP-L1-Revision` and
   `X-PCP-Rules-Revision` separately. Matching digests suppress the respective
   payloads. A changed child Rule does not resend unchanged session history.
6. On a verified home binding with no continuation, an automatic first-page
   check can send `Prefer: return=minimal`. If both validators match, PCP
   returns a bodyless 204 with `Preference-Applied: return=minimal` and
   `X-PCP-L1-Receipt`. Verify the lowercase SHA-256 hex digest of the UTF-8
   encoded `JSON.stringify([home_session_id,task_id,revision,rules_revision])`.
   An unexpected or mismatched 204 invalidates both receipts. The next
   prompt requests both payloads. All other eligible reads return JSON.
   The server checks the writer and permissions even on a 204. HTTP headers
   still consume bandwidth.
7. Record results only to the home session. Strip injected context from sync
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
and the returned ordinal to continue. For up to 20,000 rows and 32 MiB the
snapshot contains frozen message text. Larger sources up to 100,000 rows
use a compact index. Appends stay
outside the snapshot. Reading a changed or deleted indexed row returns
`409 CONTEXT_SNAPSHOT_CHANGED`. Start a fresh grant and read the first page
again. Revocation and grant rotation invalidate both kinds of snapshot.

Each JSON history reply is limited to 256 KiB. Continue with the returned
`next_after` even if the page was shorter than requested. A truncated
message contains its first 32,768 Unicode characters. Select the same
`snapshot` with `ordinal=N&offset=32768` instead of `after` and `limit`
on the messages endpoint. This returns just `message`, its `offset` and the
next character offset alongside the source and snapshot. Continue until
`next_offset` is null. Keep the same task ID if one was used. A legacy
snapshot that lacks the remaining text requires a new grant.

## Related implemented documentation

- [API reference: human task operations](protocol.md#tasks-sprint-board)
- [Data model](data-model.md)
- [Connection purposes and continuation](plugin-protocol.md#purpose-lifecycle-and-continuation)
- [Adapter installation and explicit resume](adapter-install.md)
- [Service grants, recall and search](service-sync.md)
- [Projects and session context metadata](projects.md)
