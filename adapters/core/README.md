# Resume a PCP session

Use the **origin external key** (`device:kind:native-id`) on both machines. It identifies one PCP session even if you move directories. A title or task ID is not a session key.

Install the helper on the host where you run the provider, from a PCP checkout:

```sh
sh adapters/core/install.sh
~/.local/bin/pcp-resume --help
```

Configure `~/.config/pcp/codex.json` (or pass `--config FILE`) with `baseUrl`, `deviceId` and optionally `tokenFile`. Set `deviceId` to this machine's enrolled device ID, even when fetching another device's transcript. The default token file is `~/.config/pcp-operator/session-import.token`. Keep the file private. PCP must use HTTPS except for local loopback testing.

**Resume the original thread on its host**

In a local terminal, enter the existing workspace and run the command yourself.

```sh
~/.local/bin/pcp-resume --native --key 'origin:codex:12345678-1234-4234-8234-123456789012'
```

The helper requires a scoped credential with `read_all`, resolves the exact external key with PCP, checks the configured device, then starts `codex resume ID`, `claude --resume ID`, or `opencode --session ID` in your terminal. The provider must be installed and its native history must still exist. An empty remote transcript does not prevent native resume. No inbound agent listener, host credential, or shell command from the server is needed. OpenClaw and AstrBot continue through their existing channel grants, not this CLI.

**Read a transcript from another machine**

In an installed Codex or Claude Code plugin, request a transcript handoff with the exact external key. You can also use a local shell.

```sh
~/.local/bin/pcp-resume --key 'origin:codex:12345678-1234-4234-8234-123456789012'
```

This requires `read_all` and `mint_tokens` covering the source session. PCP issues a one-hour token that can only read that session's transcript. The adapter refuses empty recordings and redirects. It prints the transcript to standard output after filtering terminal controls. Use a private terminal and keep transcripts out of shared logs. Load it as history in the destination conversation. This handoff creates no PCP records and does not rebind the new native thread or give it write access to the source. Files, running tools and unsynced turns stay on the origin host.
