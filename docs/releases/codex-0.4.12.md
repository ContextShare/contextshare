# Codex plugin 0.4.12

This version adds an opt-in [Approval waiter](https://github.com/ContextShare/contextshare/blob/pcp-codex-v0.4.12/docs/approval-adapter.md) and
the `pcp-approval` skill for users who prefer decisions on the PCP board.
It requires core 0.4.31 with Approval enabled for remote decisions.
Sync and recording remain independent of Approval.

Use the existing enrollment and run the command in the original, active
thread. The owner can ask for clarification, review the revised choices
and submit one decision from the board. The waiter returns a JSON event.
It cannot execute an option or grant permissions. If the waiter reports
uncertain delivery, reconcile the decision locally before continuing.

The plugin stops repeating the context warning on each prompt when sharing
is off. It clears failed grants and retries on the next prompt. Disabled
access remains disabled until the server confirms a new grant for the
correct session and task. A plugin newer than the server's listed release
no longer reports a spurious update.

Download the archive and `SHA256SUMS` from this release. Verify the archive
against the checksum before extracting it into a new, permanent directory.
Use Node.js 22 or later with a native Codex CLI on PATH. Run
`node install.mjs` inside the extracted package, then restart Codex to load
the new hooks. Your existing device enrollment stays in place. Keep your
previous package so you can reinstall it and restart Codex to roll back.
