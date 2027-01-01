# Codex plugin 0.4.18

When a prompt cannot acquire the writer lock, the plugin records a missed
refresh for that run. Later context commands wait for a successful refresh
before using shared history. A read already in progress discards its result
if it sees that a prompt missed the lock. A busy read-only command leaves a
healthy snapshot intact. The local diagnostic command reports `busy` until
the next successful refresh.

Startup and prompt requests share a 45-second network budget. This leaves
time for the hook to release its locks and flag stale context before the
60-second hook limit. Individual requests keep their shorter timeouts.
The background watcher can retry an interrupted sync with the original
run ID. The last verified receipt stays intact. Slow disk reads and local
transcript parsing can still take additional time.

Use the [installation and rollback steps](codex-0.4.14.md#install) with a
verified archive. Keep the current enrollment and sharing preferences.
Restart Codex when ready to load the new hooks.
