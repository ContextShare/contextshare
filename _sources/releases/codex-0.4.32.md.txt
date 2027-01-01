# ContextShare for Codex 0.4.32

This is a release candidate. The advertised version remains
[0.4.31](codex-0.4.31.md) pending native Windows verification.

On startup, resume or a change of writer, the adapter refreshes the
current task's remote rules. Check each eligible condition and include
an observation. Refresh L1 to retrieve the selected Markdown actions.
Read the scope of change with each action and report the verified result.

When startup is waiting for a title or a delegated session has no
verified parent yet, the adapter tells the agent what is missing.
Each child uses its own registration and checks its own conditions.
An existing conversation keeps its original binding.

The commands for naming the task and retrieving its rules use the same
session ID. They quote plugin paths containing spaces and apostrophes
for PowerShell on Windows and POSIX shells elsewhere.

If the service cannot verify the current selection, discard earlier
rules. Check the project and task links before continuing affected work.
See [project rule delivery](../agent-instructions.md#project-rule-delivery).

After release, verify the published archive and checksum. After an approved upgrade,
restart Codex and review the hooks. Existing enrollment stays in place.
