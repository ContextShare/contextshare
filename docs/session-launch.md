# Session launch feasibility

The dashboard receives the same nullable `codex_thread_id` as the Board, not the raw external key. The server checks the owner (or admin viewing a legacy unattributed import), agent, device and thread UUID. Archived and group sessions are excluded.

The first experiment targets the Windows Codex app. It is enabled per browser in Settings and appears only for an inactive synced Codex session with a native id. The control is a user-initiated `codex://threads/<native-id>` link; the browser cannot prove that the app is installed before the click, so the app must register the protocol. No transcript or credential is placed in the URL.

| Client and platform | Firefox | Chrome | Status |
| --- | --- | --- | --- |
| Codex app on Windows | Feasible as a user-initiated protocol link | Feasible as a user-initiated protocol link | Implemented behind the experiment toggle |
| Codex app on macOS | The current implementation is disabled | The current implementation is disabled | Revisit after a documented app URL contract is available |
| Codex app on Ubuntu/Linux | The current implementation is disabled | The current implementation is disabled | Revisit after a documented app URL contract is available |
| VS Code Codex plugin | No reliable browser-visible install signal or stable resume URI is available | Same | Keep hidden until the plugin reports an installed-client capability and command |
| VS Code Claude Code plugin | No reliable browser-visible install signal or stable resume URI is available | Same | Keep hidden until Claude Code exposes a destination-specific resume contract |

Browser user-agent detection is only used to avoid presenting a known unsupported target. It is not treated as proof that the desktop app is installed. The user gesture remains required because browsers may block automatic external-protocol navigation.
