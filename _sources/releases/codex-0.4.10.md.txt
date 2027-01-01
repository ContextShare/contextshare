# Codex plugin 0.4.10

The watcher now retries changed, tracked transcripts when the platform cannot
report a native writer handle. It preserves the same writer run and leaves idle
leases to expire. Pending titles no longer cause premature closure on Windows.

Restart Codex after installation. Use `pcp-instance.mjs doctor THREAD_ID` to
compare the local file against its last upload receipt and inspect watcher and
lifecycle status without uploading anything. See the [Windows troubleshooting
guide](https://nesbitt-bot.github.io/personal-context-protocol/session-lifecycle.html#check-a-windows-thread).
