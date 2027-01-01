# Codex plugin 0.4.3

PCP stores settings and recorded context. Codex runs locally. This release keeps model and reasoning unknown to PCP. Binding and sync settings
remain remote-managed, while each local Codex profile or session keeps its own
model policy without remote overwrites.

Upgrade existing Codex plugins to 0.4.3: older versions reject unknown model
settings, so their watcher cannot resume sync until upgraded.

## Install or update locally

Requires Node.js 22 and Codex with plugin support (tested with Codex 0.162.1).
Download `pcp-codex-v0.4.3.tar.gz` and `SHA256SUMS` from this GitHub release.
Verify the archive before extracting, keep the extracted directory in a stable
location, then run:

```sh
sha256sum -c SHA256SUMS
# macOS: shasum -a 256 -c SHA256SUMS
# Windows: compare Get-FileHash -Algorithm SHA256 with SHA256SUMS
tar -xzf pcp-codex-v0.4.3.tar.gz
node pcp-codex-v0.4.3/install.mjs
```

The installer backs up and updates an existing PCP marketplace registration,
restoring its previous source if installation fails. It checks every packaged file against `release.json`, installs through
Codex's marketplace command, and retains enrollment, receipts, and configuration.
The manifest records protocol, capabilities, and source commit. Set `PCP_URL`
to your PCP origin on first installation; the interactive installer prompts when
no origin is configured. Set `PCP_AUTO_BIND=0` to install without starting login. Checksums detect
corruption; obtain the archive and checksum from the trusted GitHub release.
Restart Codex after installing so its hooks load the new version. Old polling
processes exit at their next interval when an installed update changes the version.


After installation, the assistant starts automatically when a PCP origin is already
configured locally. It prints a ten-minute approval link. Open it in a signed-in PCP
browser and approve the device; the plugin activates its locally generated credential and writes
the local private config automatically. To start it manually:

```sh
node pcp-codex-v0.4.3/adapters/codex/bin/pcp-instance.mjs bind --base https://pcp.example.com
```

The URL contains only a short-lived approval code, never the instance credential.
For headless environments, use the manual `enroll` command with a credential created
in Settings. The binding assistant starts the local watcher automatically. Start a new Codex
session to activate the installed hooks. The CLI's `watch` command can also
start continuous polling. Use `status` for local diagnostics and `once` for
an immediate check.

## Scope and limits

- PCP holds sync enablement and poll interval. Model and reasoning remain local and unknown to PCP.
  Local provider URLs and credentials remain local. No remote shell, installation
  commands, file browser, or arbitrary host log collection is exposed.
- A local watcher checks every 30–300 seconds with jitter/backoff. Offline machines
  keep their last applied sync config. Model and reasoning remain local and unknown
  to PCP. Running sessions and new sessions retain their local model policy.
- SessionStart, Stop and SessionEnd hooks track native Codex transcripts. Existing
  archives are not automatically bulk imported. Retries replay stable message IDs
  without duplicating turns; unchanged sources are reverified at least every five
  minutes while polling. Hidden reasoning and tool output are excluded; user and
  assistant transcript text is redacted for known secret patterns.
- Reports contain structured diagnostic codes and unresolved sync count, not raw
  logs or credentials. Detailed source files remain local.
- Previously imported unowned sessions require the existing administrator claim
  flow before an owner-scoped instance can append them. Enrollment never silently
  takes ownership of existing records.
- Handoff refuses queued, failed, empty, inaccessible or changed snapshots. It saves
  a new transcript file; it does not transplant native agent state. An offline
  source may have newer unsynced turns. Compacted source identities that are no
  longer present remotely fail verification instead of claiming complete migration.
- Package updates are explicit local installations. Remote settings cannot install
  executable code. Automatic updates, additional provider adapters, source-flush
  challenges and automatic bug reports remain future work.

Example cross-machine recorded-context handoff, using the second machine's own
instance credential for the same user:

```sh
node adapters/codex/bin/pcp-instance.mjs handoff \
  --key DEVICE:codex:NATIVE_UUID --output context-snapshot.md
```

## Maintainer release

Run plugin tests, server tests including PostgreSQL, typecheck and production build.
Commit and push `main` to deploy through Jenkins. Verify webhook cause, exact commit,
health and migration. Create a new `pcp-codex-vVERSION` tag on the verified commit;
the GitHub Actions release workflow tests, packages and publishes the archive and
checksum without overwriting existing releases. Server and plugin versions are
independent. Self-hosters can build the same source or run
`node scripts/plugins/package-codex.mjs` locally.
