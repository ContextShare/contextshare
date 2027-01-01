# Codex plugin 0.4.5

Requires PCP server 0.4.19. Adds canonical session registration, generated task
naming, writer leases, verified final flush/release, and automatic task context
through explicit owner policies. Startup/prompt hooks include bounded ancestor
briefs and history commands; read credentials remain in private local state.

Install the verified release package and restart Codex. Existing connections,
session identities and receipts are preserved. Legacy manager-only hooks do not
implement this lifecycle; connect the plugin through Settings. See
[session lifecycle](../session-lifecycle.md) for setup and remaining boundaries.
