# PCP provider adapters

| Adapter | Records and syncs | How to continue |
|---|---|---|
| Codex (`adapters/codex`) | Registers the native thread and reports presence. A separate sync writer supplies the transcript and receipt. | Resume the exact UUID on its origin host, or use the plugin's `contextshare-resume` skill to load recorded history on another host. |
| Claude Code (`adapters/claude-code`) | Looks up session status at startup, warns on offline resume of a previously synced session, and offers manual `pcp-sync`. | Resume the native UUID in its project or use the `pcp-resume` plugin command for a transcript handoff. |
| OpenCode (`adapters/opencode`) | Session Manager indexes and merges turns, registers projects and workspaces, and records cursors; the presence hook reports sync separately. | Use native `--session` on the origin, archive transfer for native data, or the `pcp_resume` tool on another host. |
| OpenClaw (`adapters/openclaw`) | Service grants, bounded recall/search, queued turn and compaction uploads, claims and delegated work tracking. | Continue through the original channel/principal and its grant. No coding CLI session is launched. |
| AstrBot (`adapters/astrbot`) | Signs platform identity and delivers broker turns. | Continue through its authorized channel. |
| Importer (`adapters/session-import`) | Imports saved coding sessions and maps projects/workspaces across devices. | Supplies recorded history; it does not launch a provider. |

See the [installation and resume guide](adapter-install.md) and the [migration and dashboard plan](plans/agent-plugin-migration.md).

## Codex 0.4.0 installed-instance MVP

Codex now supports owner-scoped remote settings, observed versions/capabilities,
local polling, append-only transcript identity verification and checked snapshot
handoff. Other adapters retain their existing behavior; this release does not
claim cross-provider settings support. See [release and limitations](releases/codex-0.4.0.md).
