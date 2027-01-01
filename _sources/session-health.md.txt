# Reading session health

Start with three separate questions. Is the agent reporting activity? Is
the recording current? Has someone accepted the result? A session can
have different answers to all three.

Open **Settings → Health & diagnostics → Session health**. Filter your
recordings by title, device, agent or ID and select one. From an open
recording, **Session settings → Health & diagnostics** selects it directly.
Use **Open recording** to review its messages before marking an outcome.
The diagnostics view reads one assessment at a time and keeps the
transcript in Sessions. Live connection indicators stay visible there.

## Evidence available today

| Signal | What to check | What it establishes |
| --- | --- | --- |
| Working | `session_presence.activity = working`, a non-closed `state` and server `seen_at` within the site inactivity cutoff (default 30 seconds) | The reporter recently observed work. A fresh idle report keeps the connection alive. Legacy reporters without activity can light the UI based on freshness alone. |
| Waiting for approval | The authorized [Approval](components/approval.md) item is `open` for this session, task, writer run and revision | The owner owes a decision on that question. Independent work may continue. `clarification` puts the next action with the agent. `answered`, `claimed` and `consumed` track delivery, without proving execution. |
| Turn complete | The verified recording ends in a measured message belonging to the latest `session_stats` round with `state = complete` | A turn ended. A late `notification_completions` entry alone cannot identify the last recorded turn. |
| Interrupted | The same evidence with `state = cancelled`, such as a recorded Codex `turn_aborted` | That turn was interrupted. A failed tool describes that operation only. Missing Stop, a lost connection or an unfinished timer leaves the outcome unknown. |
| Owner outcome | The latest `session_outcomes` decision for this owner matches the current verified result | The owner chose Ready for review, Done or Terminated for this recording. A clear decision removes the mark. |
| Task complete | `tasks.completed` and `completed_at`, with task audit or `delegation.completed` events for provenance | A board action or delegated completion can close a task. Later work can reopen it. Session outcomes leave this control independent. |
| Stale or unavailable | A non-closed presence report has reached the site inactivity cutoff, or the latest sync cannot be verified | Show loss of contact and recording freshness separately. A never-monitored session has no liveness evidence. |
| Unmeasured | Missing Stats data or a gap outside the union of measured action intervals | Time is unclassified. Keep overlapping actions from double counting. A turn bounds the clock but does not explain every gap. |

Read presence through `src/lib/presence.ts` and `session-presence-store.ts`.
A presence run can change independently of the writer. An unexpired
`session_writer_locks` row grants recording authority. It cannot establish
progress. Windows Codex can close its light after 45 seconds without
fresh evidence and restore it when the same turn resumes. A missed Stop
can still be detected in the tracked rollout. See
`adapters/codex/lib/windows-presence.mjs` and `local-activity.mjs`.

Use the board projection in `src/lib/approval/store.ts`. Stored
`approval_questions.state` alone misses expiry, writer availability and
revocation. An offline, expired, cancelled or local question grants no
decision. For elapsed owner waits, `src/lib/approval/decision-waits.ts`
pairs each create or revision with the first qualifying response or closure,
bounded by expiry. [Stats](components/stats.md) shows authorized closed
intervals without inventing a message link. A separate `user_wait` tool
call need not be a board request.

## Distinguish stale records, drift and compaction

1. **Check the recording.** Read `sync_receipts.state`, `confirmed_at`,
   `cursor` and `last_error`. A synced receipt covers a specific snapshot.
   Offline work can still be missing. After edits or deletions, compare the
   current ordered transcript digest with `snapshot_hash` when available.
   A cursor or `source_fingerprint` alone cannot detect every change.
   See `src/lib/sync-receipts.ts`.
2. **Check what changed.** Compare the authorized task hierarchy and
   published revisions with the earlier `context.delivered` event’s
   `details_json.revision` for the same scope. A changed digest calls for
   a fresh brief. A continuation has its own source revision. The server
   records manifest preparation and cannot prove which text the model
   received or used. See `src/lib/task-context.ts` and
   `src/lib/session-continuation.ts`.
3. **Check the actual outcome.** A reviewer can identify drift by pointing
   to a specific current constraint and a conflicting result. If the brief
   changed after the work, record the change in scope separately. A
   `session_stats.action = compaction` marker can have only an end time.
   The `compactions` table holds separately submitted summaries. Neither
   proves loss of instructions, and a missing marker cannot rule it out.

## Review a session outcome

In **Sessions**, open your verified recording, inspect the deliverable
and acceptance checks, then choose **Session outcome**. Select **Ready
for review**, **Done**, **Terminated** or **Clear my outcome** and save.
Terminated records your assessment. It leaves the process running.
Saving never closes a task, answers a question or sends a notification.
Stats reads the current status for its visible page from core. It has
no separate decision store or write control.

The activity label prioritizes an actionable Approval, fresh work, then
the verified latest completed or interrupted turn. Without those signals
it shows stale or unknown activity. A lost reporter and a verified earlier
result can coexist. Disabled Approval or Stats settings hide their signals.

An agent can advise by ending its final assistant message with exactly
one standalone line, either `[PCP-OUTCOME v1 done]` or
`[PCP-OUTCOME v1 ready_for_review]`. Place it outside code fences.
PCP displays **Agent suggests** only for the last recorded assistant
message in a measured completed turn, with matching message and round
keys and no later tool in that turn. The recording has no independent
provider signature for a final answer. Treat the marker as advisory.
PCP never infers a decision from prose or preselects the suggestion.

Only the signed-in personal owner can read or save. A linked identity,
administrator override or recording credential grants no extra access.
Locked, archived, group and transferred recordings are excluded. A missing
or mismatched sync receipt hides the outcome and disables changes. Refresh
after sync or a conflict, review the new result, then choose again.

Each change appends a core decision for the displayed revision. New
messages, edits, deletions, attachment changes, material Approval changes,
binding changes and task changes such as reopening invalidate earlier
decisions. Relevant published briefs and policy revisions follow the
owned task path up to its nearest policy. A heartbeat, elapsed time or a
compaction alone leaves a mark intact. External files and offline work
can change unseen. Verify their immutable revisions separately.

See `src/lib/session-health/` and `drizzle/049_session_health.sql` for
the evidence checks. Health responses contain the current assessment
only, without transcript text, question details or past outcomes.

## When a long session helps

A longer session or a second task in the same project does not establish
drift. Three effects can pull performance in different directions.

- **Retrieval.** [Lost in the Middle](https://aclanthology.org/2024.tacl-1.9/)
  found that retrieval can depend on where the relevant fact appears.
  [LLMs Get Lost in Multi-Turn Conversation](https://arxiv.org/abs/2505.06120)
  saw worse results when instructions arrived piecemeal in simulated
  tasks. Neither study isolates switching between tasks in a repository.
- **Reuse.** On related coding issues, [SWE-ContextBench](https://arxiv.org/abs/2602.08316)
  found gains from retrieving accurate summaries of earlier solutions.
  Retain decisions and test evidence that still constrain the next task.
- **Cost.** In the SWE-agent experiments from
  [The Complexity Trap](https://arxiv.org/abs/2508.21433), masking older
  tool observations cost about half as much as keeping all output.
  Solve rates were comparable to summarization. This result depends on
  the models, harness and benchmark.

At an objective change, publish a short checkpoint with the current task
ID, constraints, accepted decisions, verified commit and tests, unresolved
questions, and next check. Link to bulky logs or artifacts. Refresh the
brief if an instruction changed. Use the task ID to hand off to a fresh
session when the old objective conflicts or a reviewer sees repeated
misses. Keep the original evidence intact.

## Proposed matched trial

- Pair comparable unfinished assignments at the same stage. Freeze the
  deliverable, tests and current brief before assigning an approach.
  Match model, tools, permissions, workspace revision and time budget.
- Randomize one assignment per pair to continue on its existing task with
  authorized source history. Give the other a new task, the same quality
  of published brief and the required artifacts, with no prior transcript.
  Isolate the two runs so sibling history cannot reveal the other solution.
  Record whether continuation uses a native thread or PCP’s fresh session
  linked to its source. Report those variants separately.
- Have a reviewer who cannot see the approach apply the same acceptance
  rubric. Compare first-pass acceptance within pairs, then corrections,
  missed constraints, elapsed time to the reviewed result and measured
  token usage. Report owner waits, incomplete runs and missing telemetry
  separately. Never substitute zero for missing measurements.
- Inspect regressions and unauthorized access first. Report pair counts
  and uncertainty before adopting a handoff policy. A compaction count or
  session length alone cannot establish when a new task helps.
