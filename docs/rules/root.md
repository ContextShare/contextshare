# PCP root rules

These rules apply across the project, including its components and agent
adapters. Keep them together for the planned merge into the shared agent
instructions.

## Builds, tests and releases

When working on ContextShare or any component, review source and write
checks in the workspace. Run all tests, builds and migrations on the
remote Jenkins worker through the push webhook. Never start local test
services or containers, run a local suite, or build an image locally.
Pass this rule to each worker. Verify the push cause, commit and result.
For a release, compare the deployed commit with that push.

## UI components

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## Persistent sessions

Use the main session to schedule work, delegate independent subtasks when
permitted, review results and verify the combined outcome. On start, resume,
compaction and each new request, read the current task description and
subtasks. Keep a detailed checklist on the task board. Record each goal,
priority, next action, dependencies, assigned worker, blockers, progress
and verification. Preserve owner edits.

Track unrelated requests separately. Keep existing goals active unless the
user explicitly cancels or replaces them. Resolve conflicting priorities
or changes before overlapping edits. Give each subagent a bounded scope
and a separate writer. Register its session against its subtask when
possible, verify the link and record its result. Pass only the task ID
for shared context. Never share credentials or reuse another writer.

Send user questions and clarifications through ContextShare Approvals
when enabled. Keep secrets, sign-in and native permissions local. Record
the pending request and pause only dependent actions. Pick the next ready
item from the description or subtasks and keep independent work moving.
Recheck pending decisions at milestones, reconcile before any fallback
and apply each verified answer once within scope. Silence, expiry and
cancellation grant no permission. Wait only when all remaining work is
blocked. Mark items done after verification and leave a clear handoff for
anything outstanding.

## Continue independent work during a decision

When a request needs the owner's decision, pause only the actions that
depend on the answer. Keep the original approval request open and record
which actions it blocks. Continue building, reviewing and testing the other
authorized components. Run independent work in parallel when permitted.
Use the task ID for a handoff and keep each worker on its own writer.

Check for the decision at natural checkpoints. Apply a verified answer
once to its stated scope. A missing answer, cancellation or expired request
grants no permission. Wait only when every useful remaining step needs the
decision or another outstanding dependency.

## Keep development documents in the repository and Artifacts

When a service uses Trance-0/AGENTS.md, keep generated or revised development
documents at their normal repository paths. Also upload each document to the
matching ContextShare task in Artifacts for future agent reference and working
notes. Do this for new work and when migrating existing development docs.

Use a stable name derived from the repository and relative path. Record the
source path and commit or content digest on the task. Check for an existing
copy first. Skip identical content. When a copy changes, review any independent
Artifact edits and save a new version against the reviewed head. Keep both
copies and verify the uploaded content. Never overwrite a newer scratchpad
edit silently.

Use only authorized task access. Exclude secrets, private transcripts and
build output. If Artifacts or upload access is unavailable, keep the repository
copy, record the pending upload and continue other work. Route any decision
through Approvals when enabled. Retry when access is available.
