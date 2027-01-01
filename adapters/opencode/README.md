# ContextShare for OpenCode

## Native sessions and Stats

OpenCode 2.6.4 and 2.6.6 load the Promise plugin from a directory. Keep the adapter
checkout intact and add this directory to the `plugins` array in
`~/.config/opencode/opencode.jsonc`. Use the actual absolute path on your device.

```json
{
  "plugins": ["/path/to/personal-context-protocol/adapters/opencode/contextshare"]
}
```

On OpenCode 1.x, create a file such as
`~/.config/opencode/plugins/contextshare.js` with the two legacy hooks instead.
Keep only one copy of the task context hook.

```js
export { PcpTaskContext } from '/path/to/personal-context-protocol/adapters/opencode/task-context.mjs';
export { ContextShareStats } from '/path/to/personal-context-protocol/adapters/opencode/contextshare-stats.mjs';
```

Restart OpenCode. The context hook requests the current Conditional Rules
for each model call. It refreshes unchanged task history only after a reset,
such as a restart or compaction. If access fails, the hook marks earlier
rules as stale and retries on the next request.
On a new session it asks the agent to register a descriptive task title.
Registration uses the account upload connection described in the
[device setup instructions](../codex/README.md). Imported sessions and v2 forks
are excluded. The existing presence-only and manual import workflows stay separate.

Use the current session's task context command with `level L1` while the
affected files are unknown. Once you know the scope, use
`level L1 --path src/main.ts` and repeat `--path` for each affected file.
Use `level L1 --no-files` only when the task affects no files. Refresh L1
if the scope changes.

If your observation conflicts with a saved task decision, follow the Rules
link and ask the owner to review it. Only the owner can approve a
**Temporary session exception**. Refresh L1 after review.

Installing this recorder and enabling the shared device Stats setting authorizes
upload of the visible, redacted transcript **including history available in the
current native session**. Review the destination and account first. Enable
sync and the Stats component on the server. From the checkout root use
`node adapters/codex/bin/pcp-instance.mjs stats status` to check device consent,
`stats on` to enable it, and `stats off` to stop new uploads. This choice also
applies to Codex on the same enrollment. A new enrollment starts disabled.

Each completed v2 step or execution and each v1 idle event triggers a snapshot.
The recorder checks the registered run, account, device and consent before
writing. It verifies transcript IDs and content with the server before uploading
Stats. The transcript remains synced if Stats is unavailable. Retry checkpoints
store digests only. Ordered event digests preserve the newest round and final
reply across restarts and compaction. An interrupted batch resumes on the next
eligible event.

### What the measurements mean

- OpenCode 2.6.4 and 2.6.6 report request dispatch, first token, stream end and completion.
  The timeline separates waiting for the first token from streaming and tool time.
  Older messages without these boundaries show elapsed response time, which may
  include tools. A question tool measures the time it spent awaiting input.
- A model step contributes its token counts once. Cache reads are part of input,
  and reasoning is part of output. Missing or inconsistent measurements remain
  unknown. Individual commands receive no invented token allocation.
- Known tools and command labels such as `ls`, `python -m pytest` or `npm run dev`
  come from a fixed vocabulary. Live v2 Code Mode calls use paired execution hooks.
  Public web destinations come from structured URLs. The recorder strips queries,
  fragments and credentials and drops private or opaque destinations. Raw tool
  arguments, outputs, reasoning, synthetic messages and system text stay out of Stats.
- The v2 context API exposes the current window after compaction. A fresh install
  cannot recover older windows, live-only nested calls or expired search results.
  Events without a visible transcript anchor stay local. In-flight messages wait
  until a completed snapshot. A run can submit up to 20,000 transcript messages
  per snapshot and 50,000 distinct Stats events per session.

## Check a recorder upgrade

Use an isolated OpenCode profile with a mock provider and a test enrollment.
Check direct shell, read, write, edit, glob, grep and web search calls and a
Code Mode execution containing a shell command and a search. Compare the
sum of the two provider reports with the stored total. Confirm both waits
are present, a retried batch adds no duplicate charge, and the public source
omits its query string. Keep private arguments and tool output out of Stats.
These eight scenarios passed on 2.6.6 on December 20, 2026.

## OpenCode Session Manager

`session-manager/` contains the plugin source. The host supplies the shared OpenCode libraries. The build emits the distribution loaded by the existing plugin ID. See [release and rollback](../../docs/plans/agent-plugin-migration.md).

## OpenCode 1.x presence

To enable, add a file in the OpenCode global plugins directory (for example
`~/.config/opencode/plugins/pcp-presence.js`) with one export pointing to this
checkout, and restart OpenCode:

```js
export { PcpPresence } from '/path/to/personal-context-protocol/adapters/opencode/pcp-presence.mjs';
```

Uses the same private PCP configuration as `adapters/codex`. Selected or
busy sessions report every 20 seconds, not every session in the import index.
An imported Codex session reuses its original device and thread key. Its light
requires an acknowledged PCP push fingerprint matching the source file on disk.
Native OpenCode sessions require a matching receipt from `node adapters/session-import/import-sessions.mjs --upload` against the live OpenCode database. Missing or outdated receipts show
red, not green. The presence plugin itself does not upload transcripts.

In OpenCode use the `pcp_resume` tool with the origin external key to pull the recorded history into the current conversation using the existing Session Manager configuration.
