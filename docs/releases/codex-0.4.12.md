# Codex plugin 0.4.12

This version adds an opt-in [Approval waiter](../approval-adapter.md) and
the `pcp-approval` skill for users who prefer decisions on the PCP board.
It requires core 0.4.31 with Approval enabled for remote decisions.
Sync and recording remain independent of Approval.

Use the existing enrollment and run the command in the original, active
thread. The owner can ask for clarification, review the revised choices
and submit one decision from the board. The waiter returns a JSON event.
It cannot execute an option or grant permissions. If the waiter reports
uncertain delivery, reconcile the decision locally before continuing.

The source version identifies a build candidate. Check the release list
for a published package before using it on another device.
