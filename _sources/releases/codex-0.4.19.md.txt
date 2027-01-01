# Codex plugin 0.4.19

Long sessions with many tool results can now keep syncing after their
native transcript grows past 64 MiB. Previous versions rejected the whole
file at that size. The plugin streams records, keeps only visible redacted
messages and checks the complete file again before confirming a sync.

## When the transcript changes

If a tool or message arrives during upload, the watcher queues a new
attempt. For five minutes the same active run can reuse a verified prefix
of at least 20 unchanged messages. This saves round trips. Every changed
snapshot still needs a complete server proof and a matching local SHA-256
digest. Final sync sends all messages. When the watcher holds the writer
lock during SessionEnd, it can finish that close on its next poll.

The local transfer hint contains a digest, count, timestamp and binding
identifiers. It contains no message text or tool output. Optional Stats
collection still requires consent and a verified transcript. Existing
sharing and notification choices stay in effect.

## Limits and recovery

One JSONL record can occupy up to 16 MiB. A session can hold up to 20,000
visible messages, 100,000 characters per message and 64 MiB of redacted
UTF-8 message content in total. Invalid UTF-8 and partial JSON stop the
attempt before upload. The next poll retries from the original file.
Keep the original transcript intact.

Use the [installation and rollback steps](codex-0.4.14.md#install) with a
verified archive. Restart Codex when convenient to load updated hooks.
