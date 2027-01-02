# Root tasks, coordination and chat commands

**January 2, 2027 · Three independent proposals pending owner review.**
Each can be tried separately. This plan leaves existing records, agent
permissions and chat behavior unchanged.

## 1. Should the board open on root tasks?

**Recommend opening on root tasks with a Categories switch.** A root task
names an objective. A category files sessions and can limit access. Show
the authorized task tree, a separate list of sessions without a task and
an explicit archive filter. Keep existing category links and folder access.

For example, the owner could map the label `Research` to an eligible
open root called *Compare search methods*. A newly registered, unassigned
task named `[Research] Compare indexing costs` could join that root.
An explicit unknown label stays ungrouped. Only unlabeled work can use
the configured default. Preserve explicit parents, project assignments,
continuations and earlier work. Keep the existing [grouping checks](../components/rules.md#group-new-tasks).

Two alternatives are to keep Categories first with links to roots, or to
offer a reviewed conversion for individual private categories. The first
saves migration work. The second can simplify navigation but needs a
separate owner decision for every affected tree.

**Why a view first?** Folder tokens check the category ID. Moving a task
can refile its sessions, change the closest project supplying Rules and
change the parent and sibling history available to an agent. A visible
session alone cannot authorize moving its whole task. Before any future
conversion, preview affected IDs, inherited Rules and access differences.
Exclude archived, shared, locked, mixed-owner or policy-restricted work.
Reject cycles and paths over 32 levels. Keep old IDs and an audited mapping
of previous parents, positions and categories for reversal. Recheck
permissions and concurrent edits before applying or undoing a move.

## 2. When should a coordinator run?

**Recommend a hybrid.** Keep one straightforward request in the current
session. For authorized delegation, let board events track ready work.
Bring in a coordinator for independent assignments, conflicting edits,
blockers or combined review. Give it the current brief, changed task IDs
and dependencies. Avoid repeated history reads and idle model calls.

For example, delegate filter design and accessibility review independently.
Queue two edits to the same component in order. Release the final review
only after both results arrive. A dedicated manager for every request
gives consistent oversight at the cost of another session. Deterministic
event routing alone can handle routine queues but should leave ambiguous
dependencies for a person.

Each worker uses its own native identity, writer lease, task and L1 check.
After interruption, reconcile the board with existing assignments before
retrying a dispatch. Deduplicate by assignment and revision. Pause on a
missing parent, changed placement or lost lease. An observing manager cannot
take over the original parent's writer. Only the creating parent can submit
[delegated completion](../protocol-connections.md#delegated-assignments)
after verified success. Reuse the original completion ID and time on retry.
A disconnect leaves work open.

## 3. How should chat route subtasks?

**Recommend opt-in command mode on the chat board.** Preview ordered rows
with the operation, request, assignee and dependencies before dispatch.
Leave ordinary chat, native commands and standalone `PCP-RESUME` unchanged.

```text
plan: compare options; code: add filters; check: review
code: preserve "a; check: b"; check@reviewer: inspect filters
action: prepare a release summary
```

Recognize a header at the start and split only at an unescaped semicolon
followed by a known header outside quotes, inline code or fenced code.
Preserve other semicolons. Flag empty rows, unclosed quotes, unknown
header-like text and unavailable aliases for correction before dispatch.
Resolve `@reviewer` only against enabled, authorized local aliases. Never
silently substitute an agent. Alternatives are a visual queue with one
operation per row, or a single explicit command per turn.

| Header | Requested work |
| --- | --- |
| `plan` | Compare options and identify decisions. |
| `code` | Edit within the agreed scope after dependencies clear. |
| `check` | Review the result and identify missing evidence. |
| `action` | Perform a named operation within existing permissions. |

These headers express intent. They cannot approve a deployment, grant
access, execute pasted shell text or override a project restriction.
Discover permitted skills by local name and description. Load only the
selected skill's instructions. If a required skill is absent, pause that
row and explain what is missing.

Each assigned writer refreshes [L1](../agent-instructions.md#project-rule-delivery)
for its actual task and paths, checks pending conditions against the task
and records evidence. Refresh to retrieve selected Markdown actions.
Recheck changes of scope. Carry out each shared action once and report
the outcome for every matching key against its receipt. A header alone
cannot select a rule or prove its use.

## Pilot and measures

Start with a read-only board preview, simulated assignments and a parser
preview that creates no work. Enable each approved pilot separately for
one account. Disabling it restores the previous interface. Preserve every
existing task, session and audit record.

| Decision | Compare with the current workflow |
| --- | --- |
| Root tasks | Median time and clicks to find and file the same work, corrections, missing archive links and changes in visibility. |
| Coordinator | Calls and tokens per verified success, duplicate assignments, retries and 95th-percentile completion time. |
| Commands | Correct rows and assignees, false activation on pasted code, corrections, skill reads and bytes delivered. |

Use [matched replay cases](../components/context-benchmark.md) with the
same model, permissions, tools and retry budget. Divide total model input
and output across all sessions and attempts by verified successes. Count
cached input once. Report savings only for complete runs retaining every
baseline pass with a positive baseline cost. Track response bytes separately.
Block rollout on unauthorized access, unintended execution or missing
history. No savings have been measured yet.
