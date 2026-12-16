# Codex plugin 0.4.17

When a prompt arrives while the background writer is busy, the hook can
wait up to half a second for the local lock. When the server reports that
the set of allowed sources changed during a refresh, the hook rechecks
the active run and requests one fresh grant. Explicit history reads stay
on their original snapshot. A denied or disabled grant stays closed.

A failed refresh tells the agent to set earlier briefs aside and work
from the current user request. The hook can report a new restriction
during an outage. After a successful refresh, a later interruption can
trigger a new notice. A continuation on the same task keeps that task.

Run `node bin/pcp-instance.mjs doctor NATIVE_ID` in the installed adapter
directory to check the local state. The `context_reason` category can
distinguish a busy writer, a temporary outage, a source change and an
access restriction without revealing messages or credentials. Check
sharing settings before asking for access. Keep intentional restrictions
in place.

This package includes the [Approval recovery](codex-0.4.16.md) changes.
Use the [installation and rollback steps](codex-0.4.14.md#install)
with a verified archive. Finish pending decisions before restarting an
active client.
