# ContextShare for Codex

For a new checkout installation, run `codex plugin marketplace add "$PWD"`
then `codex plugin add contextshare@personal-context-protocol`. For upgrades
from PCP use the verified release's `node install.mjs`. It installs the new
ID before retiring `pcp@personal-context-protocol`. Keep the existing device
enrollment. Restart Codex and review the five hooks in **Settings → Hooks**
or `/hooks`. Changed plugin scripts can require a new review.

Use `node bin/pcp-instance.mjs bind --base https://pcp.example.com` with
your own server to connect a new device.

## Questions and updates

At session start and on each prompt the plugin checks the connected
account's effective Approvals setting. It uses the configured server and
does not forward the prompt to the discovery endpoint. With core 0.4.49
or later, enabled Approvals and sync, the agent asks through the board by
default. Even a new chat that still needs a title receives the routing
instruction. Where Codex supports the input hook, it redirects local
`request_user_input` calls and their desktop variants to the skill. Secrets, sign-in and native
permission prompts stay local. After a missed hook use
`$contextshare-approval` and [check the writer](../../docs/approval-adapter.md).

The first main prompt after the server recommends a newer compatible
release tells the agent to notify you and request approval for this device.
The notice appears once per device and version. The plugin never downloads
or installs a release by itself. Run `node bin/pcp-approval.mjs status` to
check availability again. A missing, unreachable or incompatible discovery
endpoint leaves input local.

## Legacy manager registration

Configure `~/.config/pcp/codex.json` with `baseUrl`
(the HTTPS origin of your PCP), `deviceId` (the same ID as your session importer),
and optionally `tokenFile` (defaults to `~/.config/pcp-operator/session-import.token`).
Use a private scoped token with `read_all` and `create_sessions` permissions.

The manager hook sends the device ID, Codex thread ID, agent name and native
thread title to PCP. It does not read transcripts, prompts or tool output.
PCP creates a private session and its linked task; resuming an existing thread
reuses the external key rather than creating a second task.

## Recording and project matching

Version 0.4.29 checks registered, active transcripts for growth every
five seconds while normal device polling continues. Check the receipt for
the exact thread to confirm uploads. The optional `recover-workspace on`
command supports Windows and Linux. Run it from the intended checkout
after verifying its Git origin. Use `recover-workspace off` to stop new
discoveries. Existing sessions retain their registrations.

At registration, an eligible local volume can add one instance-specific
hash. A clear computer maintenance title can then match this device's
default project. Narrower checkout and Git matches take precedence.
The signal contains no drive name, directory listing or file contents.

## Live presence

The enrolled watcher reports each working session every five seconds. On Linux
it checks an open thread writer descriptor. On Windows it follows a validated
prompt and recent structured turn events or an active PCP approval wait.
An upgrade starts or reuses the watcher for an enabled device upload
connection and verifies its local process lock. Confirm remote delivery
on the session board. Hook review remains a separate step.
If the desktop misses a prompt hook, the watcher can recover a recent turn
start on a registered rollout with a matching, current writer and enrollment.
Fresh, thread-specific work records allow recovery beyond the most recent
MiB, even while Windows holds the file timestamp at its launch value.
This does not start a session, renew its writer, or scan unrelated history.

The separate writer check runs every 20 seconds. During a delayed transcript
poll, the Windows watcher can renew its existing 65-second lease with new
native work from the exact thread and turn. It checks the enrolled device,
registered file, active run and server confirmation. Each event must be
less than 30 seconds old and can renew the writer once. Compaction preserves
the current turn. A stale event, pending end or expired writer cannot renew it.

Stop, abort and SessionEnd clear activity. PCP expires a silent reporter
after the site inactivity cutoff (30 seconds by default). Windows uses the
same cutoff after its first heartbeat response. A long silent turn without
fresh evidence can go inactive until work is observed again. Transcript sync
is verified independently from presence using the corresponding receipt.

The `contextshare-resume` skill loads recorded history from an explicitly selected source key. For exact native continuation on the source host see [the adapter guide](../../docs/adapter-install.md).

## Remote sync settings and verified transcript sync (0.4.4)

Use the versioned GitHub release and its checksum to install this plugin. Connect
it by running `node bin/pcp-instance.mjs bind --base https://pcp.example.com`.
The command prints a short-lived approval link; approve it in a signed-in PCP
browser and the locally generated credential is activated after approval. The
manual `enroll` command remains available for headless or offline environments.
The local watcher pulls sync settings only; model and reasoning remain unknown to PCP, and PCP never operates the host. Existing
legacy registration remains available until an instance is enrolled. See
[installation, release and snapshot limitations](../../docs/releases/codex-0.4.4.md).

For script-only clients, use `node bin/pcp-sync.mjs login --base https://pcp.example.com`. See [connection purposes and device authorization](../../docs/plugin-protocol.md).

## Updating a connected device

Restart Codex after updating the plugin. On Windows, macOS and Linux, the
release installer can wait up to 315 seconds for the previous PCP watcher
to finish its polling cycle. The watcher releases its own lock. The existing
enrollment, active sessions and sync receipts stay in place.

For a direct marketplace upgrade the first hook starts the replacement in
the background. It checks the registered PCP marketplace and plugin version
before advancing an older watcher target. Keep the Codex CLI on PATH and
the registered checkout available. If the version cannot be verified, use
the verified release installer. To roll back, run the previous release's
installer and restart Codex.

## Session lifecycle and task context

The bound plugin uses the native thread title or asks the submitting agent for
an action and target via the prompt hook before creating a task. It records the
actual model on each assistant response, acquires a writer lease before sync,
preserves human edits, and verifies final sync before
release. The startup and prompt hooks deliver L1 for the current task.
Changes to published Rules and task history refresh separately.
Review each pending L1 condition against the task, then run
`node bin/pcp-context.mjs THREAD_ID --rule KEY apply "Observed fact"`
or replace `apply` with `skip`. Fetch L1 again with the same file scope.
Use the selected instruction text and respect any session exception expiry. A compacted
thread can receive both again on its next prompt.

### Choosing a parent for a new task

Outside a project, the naming prompt can offer labels from the owner's
[task grouping settings](../../docs/components/rules.md#group-new-tasks).
Choose a label only when it clearly fits the request. Treat names as data.
For an untitled thread, prefix the new title with the exact label in
brackets, for example `[general mathematics] Check a proof`.

If Codex already named the thread, use the hook's numbered list and run
`node bin/pcp-title.mjs THREAD_ID --label 2` for the second label, or
`--label 0` for no match. The plugin adds a prefix only for registration
and leaves the Codex title unchanged. It skips existing prefixes, known
bindings and labels that would make the title longer than 100 characters.
If the title or label list changes, the turn stops, or the choice is over
90 seconds old, registration can proceed with the original title. The
owner's default applies only to unlabeled work.

### Condition checks and application reports

When `checked` is false, evaluate the condition in this session even if
another session chose Apply or Skip. Respect any active session exception.
Record only what you observed.
For example, use `--rule KEY apply "The change adds a schema migration."`
or `--rule KEY skip "Only documentation changed."`. If the task decision
conflicts with your observation, pause that action and request owner review.
The CLI links to Rules, where the signed-in owner can open the rule and
approve a **Temporary session exception**. Refresh L1 after review.

After using a received instruction, run
`node bin/pcp-context.mjs THREAD_ID --report-rule RETRIEVAL_ID KEY applied "Ran the migration twice on a disposable database."`
Use `not_applied` with a reason if you left the instruction unused. Take
the key and retrieval ID from the same acknowledged response. Keep notes
specific, free of secrets and at most 500 characters. Missing evidence
stays unconfirmed.

Core 0.4.63 adds these reports and the **Session activity** timeline.
A decision without a note remains visible as a task decision.

### Context receipts

With 0.4.30 and core 0.4.62, the plugin confirms which sections reached
a prompt or manual read. A failed acknowledgement leaves the context
available. Refreshes remember fingerprints of displayed items until the
next reset. They retain no text or feedback ID in the grant cache.

Rate a confirmed retrieval with
`node bin/pcp-context.mjs THREAD_ID --feedback RETRIEVAL_ID useful`.
Use `not_useful` for negative feedback. Append a specific applied key from
the matching L1 selection for a rule-only rating. Votes are optional,
final and scoped to that writer. Keep them independent of Apply or Skip.

Start a conversation locally. The plugin has no inbound launcher. Stop any
older launcher process separately when upgrading. For a handoff, share the
task ID alone. Use the command and current thread
ID from the hook. Run `node bin/pcp-context.mjs --help` for cursor examples
and options. Help works without a connection.

| Need | Arguments after the thread ID |
| --- | --- |
| A known task in your account | `--task TASK_ID` |
| A previous description | `--task TASK_ID --versions`, then `--task TASK_ID --revision ID` |
| A recorded conversation | `SESSION_ID --task TASK_ID` |
| Your task or conditional Rules | `--level L1` with optional `--path FILE` or `--no-files` |
| Parent, siblings or approved shortcuts | `--level L2` |
| Same root or shared projects | `--level L3` |

For an explicit transcript read, use `node bin/pcp-instance.mjs handoff --key SOURCE`
or `node bin/pcp-sync.mjs resume --session SESSION_ID`. Both write verified
text to standard output. Use a private terminal and keep transcripts out of
shared logs. Plugin state still holds credentials, leases and sync receipts.

For later pages, repeat the same command with `--cursor=NEXT_CURSOR` when
the server supplies a cursor. Otherwise use `--offset NEXT_OFFSET`. A long
task description can continue with `--task TASK_ID --revision current
--cursor=DESCRIPTION_CURSOR`. See [cursor details](../../docs/task-history-cursors.md).

L2 and L3 are on demand. For project sessions without a task, use the
session ID alone. Access depends on the device and task policies. Reading
another task leaves your current Rules in effect. See
[task history](../../docs/task-context.md) and [lifecycle setup](../../docs/session-lifecycle.md).

Startup and prompt hooks wait briefly for a local writer. When the allowed
source list changes between granting access and reading the manifest, the
hook checks the device and active run again and retries once with a fresh
grant. CLI history reads keep their original snapshot. A failed sync or
refresh instructs the agent to disregard earlier briefs and continue with
the current user request. A verified refresh restores access. Repeated
outage or restriction notices are suppressed until that recovery.

Approval `prepare` confirms the current writer lease. Context access
requires a separate check. After a temporary context outage or a missed
refresh on a previously verified writer, run
`node bin/pcp-context.mjs THREAD_ID --level L1` from the first page with
the intended file scope. The adapter requests a new grant and verifies
the full response against this writer, session, task and continuation.
Use only the new selection. The next prompt still gets a fresh check.
History reads and later pages cannot restore access. After a sync
failure, a denial, a change of writer or an interruption recorded by an
older adapter, wait for a successful startup or prompt hook.

Run `node bin/pcp-instance.mjs doctor NATIVE_ID` to inspect a thread without
contacting the server. The optional `context_reason` field records a category
such as `scope_changed`, `temporary`, `disabled` or `denied`. It contains no
message text, request details or credentials.

When `rules.status = paths_required`, read L1 with one `--path` per
intended file. Use the current thread ID from the hook.

```sh
node bin/pcp-context.mjs THREAD_ID --level L1 --path src/main.ts --path 'docs/release notes.md'
```

For work that touches no files, run
`node bin/pcp-context.mjs THREAD_ID --level L1 --no-files`. This sends
`no_files=1` and excludes only file-specific rules. Use it once, on L1
only, without `--path`. If the file scope is unknown, omit both flags.
Refresh with the actual paths before starting file work. If the hook
omits a long list or action, read the full L1 selection for that scope and
use the new response’s `retrieval_id` for reports.

Use up to 256 distinct repository-relative names of at most 512 characters
each, with forward slashes and no wildcards, empty segments, `.` or `..`.
Repeat the selection with `--offset` for later pages. Search and source
history do not accept paths. The adapter sends the names as URL query
parameters to the bound PCP server without inspecting files or saving
the selection. Shell history and upstream access logs may retain names.
Keep secrets out of file names and use a shorter selection if a URL exceeds
the server limit. A ready L1 response includes selected actions in
`rules.text`. If blocked, check the issues in the manifest and the Rules preview.

## Approval previews and confidence

On core 0.4.66 with Approvals and Artifacts enabled, keep small HTML samples
next to the private question file. Match each option ID to its page, for
example `node bin/pcp-approval.mjs wait --file ask.json --preview a=one.html --preview b=two.html`.
The confirmed waiting event links to the question and its private approval
folder. Only the named files are sent. See the [file limits and revision
workflow](../../docs/approval-adapter.md#attach-an-html-preview).

The [Approval skill](skills/contextshare-approval/SKILL.md) requires a model estimate
for every option on both new and revised questions. Each `confidence` must
be a finite JSON number between 0 and 1 inclusive. The values must total 1
within 0.001. The plugin rejects incomplete or invalid estimates before any
network request. PCP ranks questions by normalized entropy, least certain
first. Existing unscored requests can still be resumed or cancelled by ID.

## Optional session stats

Session stats start disabled on each device enrollment. After binding an upload
connection with sync enabled, run these commands from the installed adapter.

```sh
node bin/pcp-instance.mjs stats status
node bin/pcp-instance.mjs stats on
node bin/pcp-instance.mjs stats off
```

Turning stats on allows the current verified rollout of an active session,
including earlier turns in that rollout, to supply timings, tool categories,
provider token counts, command labels and sanitized public source URLs. A
compatible upgrade rechecks the active recording once. Each response is
counted once, including when a second snapshot arrives after a tool returns.
The first observed response item and usage timestamp can establish elapsed
time. Only an explicit first-token measurement establishes model wait.

Up to six recognized command labels and four structured public URLs can
identify a tool operation. Query strings and fragments are dropped. A
source path may still reveal the subject of a search. Raw commands, tool
arguments, outputs and message text stay out of Stats. Unknown values
remain unavailable. Normal transcript sync continues if stats are unsupported
or unavailable. Turning stats off stops further uploads and keeps previously
stored measurements. The local choice is separate from the account setting.
