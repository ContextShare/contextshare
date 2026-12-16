# Codex plugin 0.4.20

With PCP 0.4.40, start a recorded task with its current description, recent
edits and a compact index of sessions on the same task. Later prompts
recheck permission and use separate revision identifiers for that history
and the published Rules. If neither has changed, the hook adds no text.
The next prompt after compaction restores both even when the session
stays open. A separate history lookup never dismisses this refresh.
When both revisions match and there is no selected continuation, a
compatible server can acknowledge the refresh without a response body.
The plugin checks the receipt against the task, session and both revisions.
The writer's own automatic title and summary updates stay available on
demand without replaying the task on every prompt.

## Choose the smallest useful read

Use the command and thread ID supplied by the hook. Give another agent
the task ID for a handoff. Keep each agent on its own session and writer.
Use `node bin/pcp-context.mjs --help` to see the options offline.

| Goal | Command arguments |
| --- | --- |
| Read this task again | `--level L1` |
| Find the parent, siblings or an approved shortcut | `--level L2` |
| Browse the whole root or a shared project | `--level L3` |
| Open an eligible task anywhere in this account | `--task TASK_ID` |
| Find an earlier description | `--task TASK_ID --versions` |
| Read one description | `--task TASK_ID --revision REVISION_ID` |
| Read a session on that task | `SESSION_ID --task TASK_ID` |
| Read an unassigned project session found in L3 | `SESSION_ID` |
| Continue a truncated turn | `SESSION_ID --snapshot SNAPSHOT_ID --ordinal N --offset 32768 [--task TASK_ID]` |

When supplied, use `--cursor=NEXT_CURSOR` to continue from the last
item even if earlier entries change. Otherwise use `--offset NEXT_OFFSET`.
For a partial task description, keep `--task TASK_ID` and add
`--revision current --cursor=DESCRIPTION_CURSOR`. If the description
changes while reading, restart or choose a saved revision. For a
transcript use the returned ordinal and snapshot. A new grant cannot
continue an older snapshot. See [task context](../task-context.md) for
the full API, limits and review flow.

## Updating an existing device

Keep the existing enrollment. A normal Codex restart loads the new hooks.
The watcher checks the selected marketplace version during upgrades and
preserves explicit rollbacks. The first sync rechecks the message IDs
after removing injected PCP blocks. Matching recent transcripts can be
verified with a digest without uploading their text again.
Earlier servers still supply a compatibility manifest. An unsupported
discovery command leaves that manifest available.

Only published Rules on the current task path can supply inherited
instructions. A change to those Rules replaces the earlier selection,
including when the last rule is withdrawn. Reading another task never
applies its instructions. Direct history is subject to ownership, device
access and explicit policies. [Stats](../components/stats.md#context-use)
shows the bytes saved and advisory context drift signals.
