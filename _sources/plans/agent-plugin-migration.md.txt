# Agent tooling and PCP ownership

PCP owns the provider adapters, including the OpenCode Session Manager,
sync policy, authenticated handoff and plugin tests. The OpenCode host
distributes the generated module alongside its registry and dashboard.
The native thread and workspace stay on the device. Connected development
sessions use [remote project rules](../agent-instructions.md#project-rule-delivery).

## OpenCode release

Edit `adapters/opencode/session-manager/` in PCP. In the release job,
use its `build.mjs` with the distribution’s `opencode/lib/pcp-session-manager.mjs`
as the destination.

The existing `plugin/session-manager.ts` entry point re-exports that module. The harness's installer and release ZIP already include `lib/`; neither needs credentials or a second checkout at runtime. The bundle imports the existing harness libraries, so the registry, local index, archives, project identity, settings, cursors and dashboards retain their original paths. Deploy only one Session Manager per OpenCode instance. To roll back, restore the previous tooling release; keep session data and PCP keys in place.

## Dashboard: later phase

Move session and task dashboard features to PCP when their auth, recording storage, backups and deployment checks can move together. Keep model control, notifications and provider lifecycle tooling independent. Before cutover, verify the same user sees the same projects, the recording archive survives a restart, and the old dashboard can be restored without migrating data backwards. No dashboard deployment or storage move is part of the adapter release.
