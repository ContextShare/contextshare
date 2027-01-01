# Codex plugin 0.4.4

PCP stores sync settings and verified recorded context while Codex keeps model,
reasoning, provider credentials, and native agent state local. This release adds
purpose-bound connection credentials, owner-approved cross-machine resume, safe
credential rotation, and a standalone `pcp-sync.mjs` helper.

## Install or update locally

Requires Node.js 22 and Codex with plugin support. Verify and install the release:

```sh
sha256sum -c SHA256SUMS
tar -xzf pcp-codex-v0.4.4.tar.gz
node pcp-codex-v0.4.4/install.mjs
```

The installer preserves the existing marketplace registration, private device
credential, receipts, and configuration. A signed-in PCP user approves the
short-lived browser link; the local client receives its credential only after
approval. Credentials are hashed on the server, expire, and can be rotated.

## Standalone helper

The helper can pair and synchronize without an editor plugin:

```sh
node adapters/codex/bin/pcp-sync.mjs login --base https://pcp.example.com
node adapters/codex/bin/pcp-sync.mjs upload --file transcript.json --native-id NATIVE_UUID
node adapters/codex/bin/pcp-sync.mjs resume --session SESSION_ID
```

Current helpers print the transcript to standard output. Use a private terminal.
Uploads are verified by stable message IDs and a source fingerprint. Resume
requires an owner-approved session grant or a one-session resume credential and returns a recorded
snapshot; it never moves native provider state or unsynced local turns.

## Scope and limits

- Upload credentials are limited to the owner's device-bound sessions.
- Resume credentials are transcript-only, one-session, and short-lived.
- Revoked, expired, archived, group, or differently owned sessions are refused.
- Browser pairing codes and OAuth device codes are short-lived and single-use;
  polling is throttled and pending credentials are encrypted at rest.
- Model and reasoning remain unknown to PCP, and remote settings cannot install
  executable code or run host commands.

## Maintainer release

Run the PostgreSQL-backed server tests, adapter tests, typecheck, production
build, and `node scripts/plugins/package-codex.mjs`. Push the verified `main`
commit through Jenkins, confirm the webhook cause, deployed commit, health, and
migration, then create the `pcp-codex-v0.4.4` tag for the immutable archive.
