# Connections (protocol 1)

## Session measurements

The optional Codex and OpenCode extension is independent of protocol 1 recording.
After verifying the ordered message identities and snapshot for the active
run, `POST /api/v1/plugin/sync` may advertise `stats_version: 1`. With device
consent the same writer can then `POST /api/v1/plugin/session-stats` with
`{native_id, run_id, fingerprint, events}`. Use the exact fingerprint from
the receipt. Each batch has at most 200 events and 256 KiB. A session can
hold up to 50,000 events. The reply gives the accepted count. Replaying a
key is safe. A running tool may finish in a later batch.

Event keys and turn references are opaque hashes. A message key must
resolve within the same verified session. Send the kind, state, sequence
and only available timestamps, durations, controlled tool categories and
token counters. The server rejects extra properties. Losing a lease,
changing the transcript or disabling Stats stops further writes. A metrics
failure never changes the recording receipt. Other adapters may omit this
extension completely.

OpenCode sends `adapter: "opencode"` with a native `ses_` ID on both the
transcript verification and the event upload. Codex uses a UUID and can omit
the adapter. Server checks include the device, native key, provider, current
writer, snapshot hash, fingerprint, event anchors and account preference.
A verified receipt also advertises supported timing and detail versions.
See [event fields](protocol-components.md#components-and-session-timing).
A detail downgrade can retry timing-only events using the same keys.
It never authorizes a replay of transcript content.

## Device connections

The [capability check](protocol-connections.md#approval-decisions) lets an
enrolled device verify the owner's Approval setting before its first task
exists. Codex also compares the recommended release against its installed
version. It requests permission before an update. Check-in and discovery
share the same published release metadata.

`GET /api/v1/plugin-instances` lists only the signed-in user's instances and the
recommended Codex release. Instances are ordered by last check-in (newest first),
with never-seen instances last and creation time/ID breaking ties. `POST /api/v1/plugin-instances` creates a manual credential with required `{label, device_id, config, purpose,
session_id, expires_in}` and returns a one-time `pcpi_` credential. `PATCH
/api/v1/plugin-instances` accepts `{id,revision,config}` or `{id,revision,revoke:true}`;
revision conflicts return 409. These browser endpoints require OIDC; mutations
require CSRF. Instance and break-glass credentials cannot administer settings.

The strict config is `{schema_version:1,model:null,reasoning_effort:null,
sync_enabled,poll_seconds}` (30–300 seconds). The model fields may be omitted;
legacy supplied values are normalized to null. Model and reasoning are unknown in
the MVP and remain local to the Codex profile or session; PCP never overwrites
those local values. Provider credentials are never stored here.

`POST /api/v1/plugin/check-in` authenticates a nonrevoked, unexpired, account-authorized connection credential and
stores protocol/version/platform/capabilities, applied revision, config state,
an unknown effective model, unresolved sync count, and up to 50 structured diagnostic
codes. Returns desired config/revision, bound device ID and recommended release.
`release.update_available` is true for a plugin or helper reporting a version
below `release.version`. The browser list exposes `outdated` from the last
report, independently of presence. See [plugin update alerts](readme.md#plugin-update-alerts)
for the per-device `plugin.outdated` subscription and check-in timing.
Plugin reports cannot mutate desired config. Invalid reports return 400; unknown
applied revisions return 409. All responses containing settings are no-store.

`POST /api/v1/plugin/sync` accepts `{native_id,title?,fingerprint,messages,expected_ids?,expected_hash?}`.
New Codex sessions require a descriptive `title` (4 to 100 characters) on
initial sync or lifecycle start. Missing or generic names return 422
`TASK_TITLE_REQUIRED` without creating records. Upgrade older clients before
starting new threads; standalone uploads take `--title`. Existing keys do not
require a title. Each assistant response carries `provider: codex` and the
actual `base_model` from its message or turn, when available. This is separate
from installation settings. Model metadata does not change message identity.
The source key is derived from the credential's device and Codex UUID. Sessions
must belong to the instance's owner. Batches append using stable external IDs;
a separate empty final batch verifies expected IDs and the ordered identity/role/content hash and records a durable receipt and a checksum of the
stored transcript. Missing IDs return 409 and mark the receipt failed. Disabled
sync returns 409. New sessions and their owner/task are created atomically.

`POST /api/v1/plugin/handoff` accepts `{source_key}` and returns a verified recorded
transcript snapshot for an owned, active non-group session on any enrolled device. Manual tokens remain scoped. Incomplete or modified snapshots return
409; inaccessible sessions return 404. Offline source changes and native provider
state are explicitly excluded. No remote compute, shell, installer, or host file
access is provided. See [Codex release](releases/codex-0.4.0.md).

## Tailscale-style device binding

`POST /api/v1/plugin/bind/request` accepts local device metadata without a
credential and returns a ten-minute approval URL plus a bind ID/code for the
local poller. The code is hashed remotely and is not an instance credential. A
signed-in browser reads request metadata with `POST /api/v1/plugin/bind/status`
and approves it with `POST /api/v1/plugin/bind/approve`, selecting desired
settings. The local process polls `POST /api/v1/plugin/bind/poll`; PCP returns
approval for the locally generated credential and marks the request claimed.
The local secret never leaves the device; PCP stores its SHA-256 hash. Approval
and polling use separate secrets; the browser URL cannot poll or authenticate.
Pairing polls are single-use. After a lost poll response, the client checks in
with its locally saved credential; replaying the pairing code returns 409.

The release installer starts the binding assistant automatically when it has
`PCP_URL`, `PCP_BASE_URL`, or the existing local PCP origin. Set
`PCP_AUTO_BIND=0` for headless packaging. Manual fallback:
`node bin/pcp-instance.mjs bind --base https://pcp.example.com`.

`POST /api/v1/manager/sessions/by-key/:key/sync-receipt` is the explicit compatibility
path for existing manager clients posting the documented sync receipt body. The
parent by-key POST remains supported.

### Adapter resume credentials

`POST /api/v1/manager/sessions/:id/tokens` accepts `{"purpose":"resume"}`
with a scoped manager credential that covers the session and permits `mint_tokens`.
The response contains a one-hour transcript-only credential, the session ID and
relative `transcript_url`. Its token cannot append, rename or read other sessions.
See [adapter installation and resume](adapter-install.md).

Codex plugins older than 0.4.3 must be updated locally to accept unknown model
settings. They reject the null settings instead of applying an assumed model.

## Purpose, lifecycle, and continuation

Manual creation requires a name, purpose (`upload` or `resume`), session ID, and
expiry (`1h` or `24h`). Resume requires `1h`. Omitting fields is rejected even
when `client_type` is omitted. Manual credentials cannot rotate themselves.
Installed plugin/helper credentials expire after 30 days and rotate within seven
days of expiry via `POST /api/v1/plugin/rotate` with `{credential_hash}`. Clients
persist the new secret privately before rotation and recover a lost response by
checking in with it. The old secret stops authenticating immediately.

To [resume on another device](session-lifecycle.md#resume-on-another-device),
an enrolled plugin or helper on the same account can read the verified transcript
without a per-session grant. Continue recording in a new session.

The legacy `POST /api/v1/connections/authorize` requires an OIDC owner and CSRF, with
`{instance_id, session_id, purpose, native_id?}`. Resume grants last one hour.
The legacy `upload` purpose lets a destination report Codex activity and completed
turns via `POST /api/v1/plugin/presence` for up to 24 hours. Use a reporting UUID
for `native_id` and a separate UUID for new recordings. The original device
retains its transcript and Approval binding. Attempts to replace that permanent
binding return `409 PERMANENT_UPLOAD_BINDING_PROTECTED`, even for the same UUID.
Temporary grants can be renewed and end no later than credential expiry.
Disconnect revokes the connection and all its session grants.

New uploads register sessions and grants atomically. Existing sessions without an
upload grant reject writes. Migration 031 adopts only unambiguous device/owner pairs and
gives existing credentials a 30-day upgrade window. For a session that was
not adopted, start a new recording on the enrolled device. Legacy
manager integrations remain separate; revoke their credentials only after their
replacement connection has verified the same transcript.

## Standalone device authorization

The helper's login uses form-encoded `POST /oauth/device_authorization` with
`client_id=pcp-sync` and `scope=upload`, then `POST /oauth/token` with the same
client ID, `grant_type=urn:ietf:params:oauth:grant-type:device_code`, and the
returned device code. Open the verification URI and enter the user code, or use
the complete URI. Approval uses the same signed-in browser page as plugins.
Poll no faster than `interval`; increase it by five seconds on `slow_down`.
`authorization_pending` means wait; `expired_token`, `access_denied`, or a spent
`invalid_grant` requires a new login. Successful exchange returns the bearer
credential exactly once. If the successful response is lost, repeat login for a
new connection and disconnect the unused connection in Settings.

Use `node adapters/codex/bin/pcp-sync.mjs login --base https://pcp.example.com`,
then `upload --file transcript.json --native-id UUID` or
`resume --session SESSION_ID`. Resume prints the transcript to standard output.
Use a private terminal and keep transcripts out of shared logs. The upload input is a prepared
array of `{external_id, role, content}` messages; redact it before upload. The
helper does not read native editor archives. It saves a receipt only after the
server confirms all IDs/content and the source file remains unchanged. Rerunning
an interrupted upload replays the same IDs without duplicates. For a raw manual
credential, store `{baseUrl, token}` in a mode-600 JSON file and pass `--config`.
