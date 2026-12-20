# ContextShare for Codex 0.4.26

Windows now renews a registered writer during long syncs when recent native
activity confirms that the same turn is still running. Stale files and an
open editor alone cannot keep a writer alive. Task rows distinguish activity,
message time and verified sync time.

With device Stats enabled and a compatible ContextShare server, the recorder
now reads native command, file change, search, external tool and compaction
events. A response contributes its provider usage once, including when a
tool returns much later. Response time, time after a tool result and
explicit first-token waits have separate labels. Earlier records lacking
boundaries remain untimed.

**Privacy and upgrades**. Active opted-in recordings can add historical
command labels and public web destinations from their current local rollout.
Stats excludes raw commands, arguments, query strings, credentials and tool
output. Public source paths can identify the documents you consulted.
Run `node bin/pcp-instance.mjs stats off` from the installed plugin to stop
further Stats uploads. Existing consent and transcript receipts are preserved.

Install only after reviewing the version and verifying the official archive
checksum. Restart Codex and review changed hooks on each device. Installation
does not grant hook trust. OpenCode uses a separate adapter.
