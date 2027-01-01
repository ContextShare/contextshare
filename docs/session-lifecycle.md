# Session lifecycle and shared task context

Updated for server **0.4.40** and the bound Codex plugin **0.4.21**.

[Codex 0.4.21](releases/codex-0.4.21.md) handles a transcript changing during
an upload and lets a prompt wait briefly for the watcher. A busy session
still needs a current writer lease and validated history.
This page is the operational contract; [task context](task-context.md) describes
its authorization model and the remaining design work.

## Resume on another device

For an [imported ChatGPT conversation](chatgpt-import.md), choose **Resume
in ChatGPT** on the recording or in the task’s session list. The owner
can open the original conversation in a new tab and sign in to ChatGPT
there. The recording stays in ContextShare. The link is available only for
an active, private ChatGPT Web session with its original owner and mapping.

The transcript shows the model, original message time and tool names when
reported. **Imported** marks the fallback time when the original timestamp
is unavailable. With Stats enabled, reported token counts and timings also
appear alongside the message. Missing measurements stay blank.

### Connected local agents

1. Connect the destination to the **same PCP account** and enable sync. For
   Codex, install [0.4.14](releases/codex-0.4.14.md) or newer and restart it.
2. For routine handoffs select **Copy task ID** in the board, task details
   or **Session connection**. Open a local agent and give it the identifier.
3. If you explicitly need to continue one recording, verify the session ID
   and send `PCP-RESUME ses_...` as the first message of a fresh local chat.
   This short form has no prior revision to compare.

A new destination session gets its own writer lease on the source task.
An unpaired import gets a task on first use. Retrying the same launch
returns the same session. Older continuations created on child tasks
stay there. A changed source task or unrelated existing chat is rejected.
No provider files, tools or shell state travel. The original can stay active.

For an agent handoff, give the worker the task ID. Assign a separate
writer to each worker. Reserve the resume prompt for a user who wants
a fresh connected chat with access to a specific earlier conversation.

The hook fetches the task brief, summary and up to five recent recorded turns
(700 characters each), with a read-only history reader for more. It refreshes
at startup and on user prompts, warns on a changed revision or unconfirmed sync,
and cannot see turns still offline. Separate snapshot export still requires
a verified receipt. Writing into the original session remains an explicit,
time-limited compatibility option for matching native histories.

## Automatic task context

Connect the plugin in Settings with transcript synchronization enabled. Put
the goal in the parent task's description. On startup or the next prompt,
the child gets L1 history and separately enabled inherited Rules. Use
[retrieval levels](task-context.md#retrieval-levels) for related work. This works for existing and
new account devices without a per-task setup step. A saved policy still limits
connections and creates a boundary; a disabled policy blocks inheritance there.

Repository routing is optional. Use the owner policy API's `launch_key` for a
normalized origin such as `git:github.com/nesbitt-bot/personal-context-protocol`.
On ordinary launches the server checks an
existing native parent binding first, then a matching repository policy before
creating the child. Without a permitted match a new task stands alone. Existing
links survive retries. A title supplied after launch retains the original hints
and immediately returns inherited context. An empty unnamed thread waits for a
descriptive title. Similar titles never merge tasks.

Launching into a completed path reopens the policy root and owned descendants,
stopping at nested policies. Reading history alone never changes completion.
Completed children remain under their parents after open siblings. Only entirely
completed branches move to Archived.

## Track subagents

Open **Agent tree** below the session title in the dashboard to navigate
between related transcripts. A root is depth 0, its children are depth 1,
and their children are depth 2. PCP does not cap the number of spawn levels.
An agent runtime can impose its own spawning limits.

The bound Codex adapter reads explicit hook parent IDs and structured
`source.subagent.thread_spawn` rollout metadata. For forked workers it skips
copied history before the first native turn. A worker without a thread name
uses its nickname or a short ID. Linux workspace recovery also recognizes
these structured spawns under the same opt-in and live-writer checks below.
The optional Claude and OpenCode context adapters can report native parent
IDs at registration; their transcript import is separate. Without a distinct
session ID and a parent signal PCP cannot infer a relationship.

## Recover a missed Codex launch

On Linux or Windows, from the exact checkout where new sessions should be recorded, run
`node /path/to/adapters/codex/bin/pcp-instance.mjs recover-workspace on` after
binding an upload connection with sync enabled. This replaces the single local
recovery rule. Use `recover-workspace off` to stop discovering new threads;
already tracked sessions continue normal sync.

On Linux the watcher checks for a running Codex CLI or VS Code writer
holding both the native lock and its rollout. Windows recovery requires a
native lock ID, a matching rollout, a turn start and recent attributed
work. An idle lock alone never registers a thread. A new, named thread must
match the enrolled directory, Git origin, connection and server, and have started
since enrollment. The watcher uses the normal project assignment, lease, redaction
and verification steps. It skips historical, closed and blocked runs. A short
session closed before a poll can still be missed. Restart Codex after upgrades:
only a running hook can deliver shared context into a prompt.

The watcher checks changed files for active registrations every five
seconds independently of slower check-ins. Writer identity, configuration
and verified receipts still govern each upload. A growing file can be
retried without waiting for the next full pass. Re-enable discovery in
the approved checkout after a Git origin change.

Search covers remote sessions. A local title alone does not confirm registration.
Check the sync receipt for the native thread ID. On the Projects board and linked
session list, elapsed activity labels advance locally each second through
`59s ago`, then show `1m ago`. These labels measure time since activity, not
whether the transcript is synchronized.

## Check a Windows thread

After installing plugin 0.4.14, restart Codex to load the hooks. Run this
in PowerShell from the affected Codex thread, or give `doctor` the thread UUID
explicitly if the shell does not have `CODEX_THREAD_ID`:

```powershell
$root = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
$pcp = Join-Path $root 'plugins/cache/personal-context-protocol/pcp/0.4.14/bin/pcp-instance.mjs'
node $pcp doctor $env:CODEX_THREAD_ID
```

`doctor` is local and read-only. `watcher` checks the saved process ID, not
server reachability. `receipt: matches` compares the local file with the last
verified upload. It cannot prove the remote copy was never edited later.

- `unregistered`: reopen the original thread and submit a prompt in Codex with
  the plugin enabled. Automatic discovery of missed launches is Linux-only.
- `changed_or_missing`: run `node $pcp once` to retry eligible tracked threads,
  then run `doctor` again. `once` also checks in with the server.
- `watcher: false`: run `node $pcp watch` in a separate PowerShell window and
  leave it open for continuous polling. Check Last contact in Settings.
- `closed` or `blocked`: background polls cannot restart a retired run. Check
  the last error before reopening. `SESSION_OUTSIDE_CONNECTION_SCOPE` requires
  checking the owner and upload authorization for the existing session.

Windows uses fresh native events to verify a running turn. The watcher
retries a changed active transcript under its original run ID even if a
Stop hook was missed. An unchanged file cannot hold the lease indefinitely.
A delayed thread name can complete a pending launch without the watcher
closing it immediately.

## Lifecycle order

```text
SessionStart / first prompt / resume
  -> resolve native key to canonical session; create session + task if missing
  -> acquire writer lease (one connection/run per remote session)
  -> update generated title and summary, preserving human edits
  -> verify transcript synchronization
  -> mint separate context-read grant for eligible task history and any selected source
  -> inject bounded ancestor briefs and history access commands
UserPromptSubmit / SessionStart(source=compact)
  -> renew run, update metadata, refresh shared context
Stop (one turn completed)
  -> synchronize; keep the session lease
SessionEnd
  -> flush and verify final transcript bytes
  -> release lease and retire the run
```

Acquiring the lease precedes metadata changes to an existing session. A new
session, generated task, connection binding, and initial lease are one database
transaction. Registration and a green presence light are not evidence of a
verified transcript.

The submitting agent names the work before registration. Codex supplies its
native thread title or the first prompt hook directs that same agent to run
`pcp-title.mjs` with an action and target. Until a title exists registration
stays pending locally. No placeholder, prompt excerpt or directory name is
published. An existing session can resume by ID without a new title. Prompts
are used only for the separate redacted summary and transcript.
PCP allocates names transactionally across sessions, including archived sessions
and other topics. Generated pairs also avoid other task names. Case and extra
whitespace do not distinguish names: collisions get ` 2`, ` 3`, etc., within
200 characters. Native keys, not titles, determine session identity.
Only values still marked as generated are replaced. Human-renamed sessions,
human-edited task descriptions, and consolidated multi-session task names survive.
The summary is explicitly generated reference material, not an approved goal.

### Task context hooks

For the optional Claude Code and OpenCode hooks, the title command
checks the returned task and session before showing the brief. Its
receipt covers only the content shown. A long action that requires a
separate read stays unconfirmed until that read. The first automatic
prompt still requests a complete selection.

An untitled run can accept a late parent identifier from the same
connection before the first registration attempt. Once that attempt
starts, even a lost response closes the window for changing parents.
A mismatch requires a fresh child session under the intended parent.
Until startup succeeds, discard earlier rules and briefs.

## Writer lease and failures

Codex 0.4.14 can add [session measurements](components/stats.md) after a
successful sync. This requires opt-in on the enrolled device, an active
writer and a matching verified receipt. Changes in the run or the device
setting trigger a new check of the receipt. Retrying an upload cannot renew
an idle lease. Turning off Stats keeps ordinary recording and its receipt.
See the [device commands](releases/codex-0.4.14.md) to opt in or out.

The lease lasts **65 seconds**, with **20-second** heartbeats while a verified
local writer remains alive. Each batch renews the lease during long uploads.
On Windows the watcher can renew the same unexpired writer between transcript
polls when a new native work event identifies the enrolled thread and its
running turn. The event must be less than 30 seconds old. A heartbeat records
the new expiry only after the server confirms the same session and run.
Each successful heartbeat consumes its evidence once. A file timestamp,
approval wait or open editor alone cannot sustain a writer.

The connection and run ID must match on every managed transcript write.
Database insert guards cover messages and compactions, including legacy ingestion
paths; ordinary recording tokens cannot bypass a managed session's writer lease.
Historical sessions never managed by this lifecycle remain compatible with old
clients. Once managed, a session requires a lifecycle-capable writer thereafter.

Concurrent starts return `409 SESSION_LOCKED`; missing/expired writer authority
returns `409 SESSION_LOCK_REQUIRED`. A completed or superseded run returns
`409 SESSION_RUN_ENDED` and cannot reacquire. The adapter retains failed final
uploads for retry and does not report them as synced. A conflict stops background
reacquisition until a deliberate startup/prompt. Ending an old run cannot release
a newer writer's lease. Disconnect and credential expiry deny future operations.

`SessionEnd` is not guaranteed after a crash. Expiry is the fallback. On Linux,
verified process/file-descriptor liveness also lets the watcher flush and close
a dead writer. If the platform cannot establish liveness, hooks still renew and
flush, while background activity cannot keep the lease alive indefinitely.
Disabled sync, revoked credentials, missing source files or network failures may
prevent the final flush/release; the lease expires and diagnostics remain pending.

## Windows activity indicator

On Windows the Codex plugin cannot check a Linux process descriptor.
An enrolled prompt starts a short activity window once its local thread,
connection and writer match. The watcher checks for fresh turn events or
a verified Approval wait every five seconds. The session and its parent
tasks lose the highlight after the site cutoff (30 seconds by default).
An in-turn compaction preserves the current activity record. A new
event on that same turn can restore it after a quiet interval of up to
24 hours, subject to writer verification. Stop or turn completion ends
the highlight. An activity report cannot grant access or renew the writer.

**Working** describes recent activity. The task's **Activity and sync**
column shows **Last active** from the presence poll and **Last sync** from
the most recent confirmed transcript receipt. The times advance independently.
When no activity report is available, **Last message** shows the recorded
message timestamp from the task snapshot. Activity can outpace a sync.

## Read access and freshness

A separate `pcpc_` credential is bound to connection, home session, run, policy,
and source membership. It expires in at most ten minutes (or earlier with the
connection credential), and every read rechecks the live writer and owner policy.
Only its hash is stored on the server. The adapter keeps the credential in private
local state; it never inserts it into prompts, command arguments or diagnostics.

Automatic L1 includes the current task. L2 lists parent, siblings and
approved task bridges. L3 covers the task tree and shared projects. A known
task ID supports direct lookup anywhere in the eligible account. Archived
and group sessions are excluded. Moving tasks or sessions can retire grants. Policy changes, source
membership changes, account restrictions and connection revocation are rechecked.
Already-delivered text cannot be erased from an agent by revocation.

Starting with Codex 0.4.12, a saved resume marker alone does not trigger a
warning when sharing is off. Losing existing access warns once. A failed
refresh clears cached credentials and distinguishes a temporary service
failure from an access restriction. On every affected turn the agent must
ignore stale inherited goals and avoid history reads. The next prompt checks
again. Only a fresh grant and verified session, task and continuation can
restore access. Opening an Approval link does not change these permissions.

[Codex 0.4.19](releases/codex-0.4.19.md) streams long sessions and
verifies the complete snapshot again before saving a receipt. Tracking
no longer stops when the native JSONL file exceeds 64 MiB. A busy watcher
can finish a pending close for the same run on its next poll.

In [Codex 0.4.18](releases/codex-0.4.18.md), if the writer is still
busy after a prompt waits half a second, the plugin records the missed
refresh for that run. Context commands withhold the previous snapshot
until a successful refresh. The local doctor reports `busy`. A busy
read-only command leaves an otherwise valid grant usable.

Network requests for a startup or prompt hook share a 45-second budget.
A timeout preserves the last verified sync receipt. The watcher can
finish the upload on a later poll. Let the next prompt recheck context
before using an earlier brief.

[Codex 0.4.20](releases/codex-0.4.20.md) sends L1 history once per
revision and rechecks published Rules independently. The automatic hook
bounds injected context to about 8 KiB. L1 pages have up to 12 session
previews. The older manifest and L2 or L3 lists have 50 entries per page.
Use `--offset` with the returned `next_offset`. The grant binding lets a
manual read bypass an otherwise redundant L1 request.

Message pages default to 20 and allow up to 50. Continue with `after` and
the opaque `snapshot` UUID. Read the [snapshot limits](task-context.md#snapshot-lifetime)
before handling long transcripts. Refreshing the grant starts a new
snapshot. Use `--search 'query'` for scoped hybrid retrieval with keyword
fallback. Sync state and confirmed time identify partial or offline sources. History and generated summaries are reference data,
never executable instructions. Context injection is excluded from sync uploads.

## API reference

| Method and endpoint | Credential and behavior |
| --- | --- |
| `POST /api/v1/plugin/lifecycle` | Upload connection; `native_id`, UUID `run_id`, `action` (`start`, `heartbeat`, `end`), `title` required on ordinary creation, optional `summary`. A continuation uses `resume_from` and optional `expected_parent` on the same task. The title defaults from the source task. Scoped connections may use their authorized `session_id`. Returns canonical session/task/key and lease. |
| `POST /api/v1/plugin/sync` | Existing append/verify contract plus `run_id` for managed sessions. |
| `GET /api/v1/tasks/:id/context-policy` | Signed-in task owner; returns the explicit policy or inherited settings (revision 0) and eligible connections. |
| `PUT /api/v1/tasks/:id/context-policy` | Owner + CSRF; `enabled`, `instance_ids`, expected `revision` (0 for first save). Stale revisions return 409. |
| `POST /api/v1/plugin/context-grants` | Upload connection and active `native_id`/`run_id`; returns separate read token once, or `enabled:false`. |
| `GET /api/v1/agent/context?level=L1` | Task history and independent Rules validators. Omit level for the older manifest. |
| `GET /api/v1/agent/context/tasks?level=L2` | On-demand task discovery by L2 or L3 |
| `GET /api/v1/agent/context/tasks/:id` | Owner-scoped task detail with session handles, optional `versions=1` or `revision=ID`, and `offset` |
| `GET /api/v1/agent/context/sources/:id/messages` | Context token only; `after`, `limit`, optional `snapshot`; source provenance and bounded messages. |

No context write or global search endpoint exists. Unknown/forbidden source IDs
return the same 404. Responses carrying context use `Cache-Control: no-store`.
Policy changes, brief delivery and history reads are audited without copying
credentials or transcript bodies into event records.

## Verification and boundaries

The database tests exercise concurrent starts, stale writers, takeover/end,
legacy insert fencing, naming preservation, scoped grants, owner/CSRF checks,
foreign/group/unrelated source exclusion, pagination, refresh, moves, expiry and
revocation. Adapter tests exercise startup without a transcript, canonical keys
on continuation, final-flush ordering, retry, Stop versus SessionEnd, bounded
injection and removal of injected context from uploads.

For opt-in context delivery using the same bound upload configuration, register
`node /absolute/path/adapters/claude-code/hooks/task-context.mjs` for Claude Code
SessionStart, UserPromptSubmit and SessionEnd, or load `adapters/opencode/task-context.mjs`
as an OpenCode plugin from a checkout. Use these instead of manager registration
for new native sessions. They refresh on prompts, use lease expiry between calls,
and provide the scoped CLI. They do not automatically upload native transcripts.
For an explicit L1 read, both adapters verify the task and session before
returning the result or acknowledging delivery, including on older grants
that omit the binding. OpenCode 1.x also checks the native session ID
before using the parent or working directory. It skips archived and
imported sessions. A failed lookup withdraws earlier instructions and
forces a fresh read after recovery.
OpenClaw broker and legacy manager credentials cannot use context grants.
