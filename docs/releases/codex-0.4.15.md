# Codex plugin 0.4.15

This client supports path conditions on an authorized task manifest.
Use the context command given to the current session. Append
`--path docs/setup.md --path drizzle/051_conditional_rules.sql` to
preview the published additions for those two files. Use forward
slashes and repository-relative file names. The option accepts up to
256 distinct paths. It cannot be used to open, inspect or upload files.

Only the manifest supports this option. Search and history queries keep
their existing permissions. An unresolved condition asks the agent to
supply explicit paths. A disabled component, missing authorization or
retired revision provides no new instructions. Git rules already loaded
by the native agent remain in their original location.

The adapter keeps path arguments out of its state file. Shell and proxy
logs can contain command arguments or query parameters. Send only file
names appropriate for the authorized scope.

Follow the [installation and rollback steps](codex-0.4.14.md#install)
with the verified 0.4.15 archive. No enrollment or telemetry preference
changes are required. See [Conditional Rules](../components/rules.md).
