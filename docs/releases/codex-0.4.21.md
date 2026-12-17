# Codex plugin 0.4.21

## Refreshing a busy session

When a prompt arrives during a background upload, the plugin can wait up to
five seconds for each lifecycle lock. Both waits share the hook’s existing
45-second deadline, including local transcript scans. An available lock adds
no wait. If a watcher releases the lock during inspection, the hook can
continue its normal retry.

When the transcript changes during verification, the watcher keeps the last
confirmed receipt and checks again on its next pass. **Source changed** means
the local transcript changed while PCP was reading it. A live prompt can
try once more with a fresh read. This also picks up a compaction that arrived
during the first read.

If the source keeps changing, the deadline expires or another writer owns
the session, PCP withholds stale context. A final close still requires a
verified matching transcript and writer. A stalled upload never authorizes
a different task or session. The retry rechecks the writer and device before
each request. A delayed Stats response preserves any newer sync receipt.

## Updating

Keep the existing device enrollment. Restart Codex when convenient to
load the new hooks. The [context read levels](../task-context.md) and
[Rules](../components/rules.md) settings are unchanged.
