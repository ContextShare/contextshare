# Install PCP adapters and resume work

For enrolled Codex devices use [child-task resume](session-lifecycle.md#resume-on-another-device).
The legacy helper also supports local native continuation and transcript reads.

Choose the provider under `adapters/` in the PCP checkout. Preserve the existing provider plugin ID, device ID and token file when upgrading. Start a fresh provider process after installing updated hooks.

| Provider | Installation |
|---|---|
| Codex | Install `contextshare@personal-context-protocol` from the marketplace in this repository. The release installer migrates the old `pcp` entry. Restart Codex and review the ContextShare hooks in **Settings → Hooks** or `/hooks`. See [approval routing](approval-adapter.md). |
| Claude Code | Run `claude --plugin-dir /absolute/path/to/pcp/adapters/claude-code`. Configure `~/.config/pcp/claude-code.json`. |
| OpenCode | Use the Session Manager in the updated tooling release. For presence, export `PcpPresence` from the checkout's `adapters/opencode/pcp-presence.mjs` in the OpenCode plugin directory. |
| OpenClaw / AstrBot | Use the existing `deploy/plugins/` sync scripts. Source paths moved; installed IDs, credentials and queue locations are unchanged. |

For terminal access, run `sh adapters/core/install.sh` on the provider instance. Its default prefix is `~/.local`. Configure the helper with a private JSON file containing `baseUrl`, `deviceId` and `tokenFile`. Pass `--config FILE` or use the existing `~/.config/pcp/codex.json`.

On the original host, enter the project directory and run `~/.local/bin/pcp-resume --native --key 'DEVICE:codex:UUID'`. This resumes the original provider thread and requires `read_all` on its PCP external key. Use `claude` or `opencode` in the key for those providers. Native resume requires a local command and the host's existing provider authorization. Installation alone does not give PCP permission to launch commands on a machine.

For a handoff, use the installed plugin command/skill or run `~/.local/bin/pcp-resume --key 'DEVICE:codex:UUID'` on the destination in a private terminal. The helper prints the transcript to standard output. That host needs a manager credential with `read_all` and `mint_tokens` covering the selected session. Only recorded turns travel. A new provider conversation keeps its own identity; use the origin host for exact continuation. An empty recording requires syncing first or resuming natively.
