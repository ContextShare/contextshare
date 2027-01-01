# Codex plugin 0.4.9

With PCP 0.4.22, a bound Linux upload watcher can recover new named threads
when a launch hook is missed. From the checkout to enroll, run
`node /path/to/adapters/codex/bin/pcp-instance.mjs recover-workspace on`.
The optional rule covers one directory and Git origin. Disable discovery with
`recover-workspace off`. Existing sessions keep their identity and receipts.

Restart Codex after installation to load the hooks for immediate registration
and inherited context. See the [session lifecycle guide](https://nesbitt-bot.github.io/personal-context-protocol/session-lifecycle.html#recover-a-missed-codex-launch).
