# Codex plugin 0.4.13

Open **Components → Approvals** to answer a waiting agent. Each question
links to its latest recorded message. The board and context fixes from
0.4.12 remain available.

With server 0.4.35, **Sessions → Session stats** shows a timeline for the
selected session. Filter by turn, message, model request or tool. Select a
row to find its message. Open the summary for elapsed time, active time,
reported token counts and the cached and reasoning subsets.

## Install and choose a device

Download the archive and `SHA256SUMS` from this release. Verify the checksum
and extract into a new permanent directory. With Node.js 22 or later and a
native Codex CLI on PATH, run `node install.mjs` there. Restart Codex to load
the updated hooks. The existing device enrollment is preserved.

Measurement uploads start off for each device enrollment. With ordinary
sync enabled, run these commands from the extracted package as needed.

```sh
node adapters/codex/bin/pcp-instance.mjs stats status
node adapters/codex/bin/pcp-instance.mjs stats on
node adapters/codex/bin/pcp-instance.mjs stats off
```

Only the active writer can add measurements to a verified session. The
extension sends timing, reported usage, tool categories and opaque links.
It excludes arguments, outputs, commands, paths and URLs. This switch never
starts a history scan or changes context-sharing permissions. Unreported
counts remain unknown. Turning it off preserves existing measurements.
The site and account must also enable Stats in **Settings → Components**.

Keep the previous extracted package for rollback. To return to it, switch
off measurements, reinstall that package and restart Codex.
