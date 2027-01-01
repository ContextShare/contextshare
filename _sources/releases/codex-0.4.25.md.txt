# ContextShare for Codex 0.4.25

The Codex plugin is now `contextshare@personal-context-protocol`. Verify
the archive and run `node install.mjs` from its extracted directory. Keep
that directory available. The installer preserves device enrollment and
receipts and removes the old PCP plugin after verifying its replacement.
Restart Codex and review the five hooks in **Settings → Hooks** or `/hooks`.

With core 0.4.49 or later the agent checks the connected account before
routing questions to **Components → Approvals**. New chats receive
instructions even while the task needs a name. If the board is disabled
or unavailable, the agent uses local input. Native permissions remain
local. See [the decision guide](../approval-adapter.md) for recovery when
hooks have been skipped. The skills are now `contextshare-approval` and
`contextshare-resume`.

When the connected server recommends an update, the next main prompt
asks the agent to notify you and seek permission before installation.
The plugin does not install updates automatically.

The installer checks that the local watcher is running for enrolled
devices with upload sync enabled. Windows can recover live status from
recent activity in a registered long turn even when the editor keeps an
old file timestamp. Unregistered chats still need a working hook or
explicit registration. For a stale writer, the approval skill can now
revalidate the same run without uploading a transcript.
