# Codex plugin 0.4.14

The plugin distinguishes explicit subagent waits, blocking user questions
and recorded timer calls. Where available it also reports turn start to
first model token and the timestamp of a context compaction. A missing
measurement remains **Unmeasured**. A legacy server continues receiving the
original event format.

On Windows an enrolled prompt can signal activity without a Linux process
descriptor. The plugin uses evidence from the matching local turn and
the live writer. An active Approval waiter can refresh that evidence.
After 45 seconds without new evidence the highlight can go quiet, including
during a long silent wait. Fresh activity on the same turn can restore it.
Closing the turn or losing the binding clears it. No new process privilege
or context access is needed.

## Install

Download the archive and `SHA256SUMS` from this release. Verify its checksum
and extract into a new permanent directory. Use Node.js 22 or newer and
the native Codex CLI on PATH. Run `node install.mjs`. On Windows the installer
can wait up to 315 seconds for a previous watcher to finish. It leaves the
process and lock intact. Restart Codex after installation to load the hooks.
The next prompt starts reporting activity. A prompt already in progress
during the upgrade may stay unlit. Keep the previous installation for
rollback. To roll back, run its installer again and restart Codex.

The existing enrollment and measurement preference are preserved. Fresh
enrollments start with measurement uploads off. Check or change this
device's preference with the following commands.

```sh
node adapters/codex/bin/pcp-instance.mjs stats status
node adapters/codex/bin/pcp-instance.mjs stats on
node adapters/codex/bin/pcp-instance.mjs stats off
```

Uploads require sync, a verified active writer, and the existing site and
account settings. PCP core stores the timing and usage fields. The library
that visualizes them has no database. Tool arguments, outputs, commands,
paths and response text stay out of measurements.

See [Stats](../components/stats.md) and [Approvals](../components/approval.md).
