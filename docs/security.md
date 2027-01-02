# Security Model

ContextShare checks human account access, browser sessions and agent
credentials separately. See [Human sign-in](auth-oidc.md) for setup and
recovery instructions.

## Repairing Stats bindings

Only a signed-in site admin with Stats enabled can preview or confirm a
repair. The server rechecks the browser session and locks the reviewed
rows before applying a change. The review excludes other accounts'
sessions and tasks. Group, identity-bound unowned, locked and actively
recording sessions cannot be claimed here. An admin can claim an
unattributed, unarchived recording with no principal for their own account.
This leaves platform identities, task ownership and transcripts unchanged.
Session moves and restores are separately confirmed and audited.

## Discovering task history

[Retrieval levels](task-context.md#retrieval-levels) control the size and
relevance of the initial response. A known task ID can reach any eligible
task of the same owner. A reviewed bridge adds one direction of discovery
to L2. Its removal leaves independent same-project and task-ID access intact.
Every read rechecks the active writer, credential, device and applicable
policies. Changes to membership invalidate the grant. A manual lookup can
retry once after reauthorization unless it carries a frozen snapshot.

A direct transcript contains conversation turns only. L3 also covers
personal sessions without a task in an active project belonging to the
same owner and shared with the home task. Each page rechecks the relationship. Historical descriptions
are limited to owner-attributed versions. Reading a task never changes the
active Rules path. The usage ledger records counts and byte sizes, with
source identifiers hashed separately for each owner.

## Component data

Server switches bound account preferences. Enabling a component grants no
additional session access. Settings changes require an authenticated account
and CSRF protection. Disabling Approvals returns unanswered requests for
local review. It never approves or rejects on the owner's behalf.

Stats uploads additionally require per-enrollment consent on the device,
the original active writer and a verified transcript receipt. The measurement
endpoint stores timing, counters, tool categories and opaque links. It rejects
unexpected fields, including tool arguments and outputs. Browser requests
use existing session visibility checks and private, non-cacheable responses.
Stopping uploads leaves previous measurements in place. Removing a recorded
message deletes its associated measurements.

Approval waits are an owner-only projection of existing board history.
Both Stats and Approvals must be enabled. Each read checks the live browser
cookie, required group, session and task ownership, board visibility,
original session binding, enrolled device credential and upload grant.
Revoked devices, replaced grants, linked readers, other administrators
and break-glass sessions cannot see these spans. Only the start and end
times leave the projection for each session. No decision identifiers,
questions, responses or waiter details are copied to measurements.

## Human Sign-in

ContextShare uses the OIDC authorization code flow with state, nonce and
PKCE S256. It checks the asymmetric signature, issuer, audience, validity
and nonce. Every provider login requires membership in the required group.
The administrator group grants additional privileges. A verified login
without the required group revokes that account's browser sessions and
personal recovery token. Group changes at the provider are observed on
sign-in. Browser activity alone never refreshes the group snapshot.

### Browser sessions

A new provider login rotates the browser session. ContextShare stores
digests of random session and CSRF values. The host-only session cookie
is HttpOnly, Secure and SameSite=Lax. Cookie-authenticated API writes
also require `X-PCP-CSRF`. The default session lasts 12 hours.

[Remembered devices](auth-oidc.md#remembered-devices) have a rolling
inactivity window of 12, 24, 48 or 72 hours. The server caps renewals
at 30 days from the original authentication. Background requests leave
the expiry unchanged. Renewal and revocation recheck the live session,
owner, device and CSRF value under database locks. A browser name or
device ID cannot authenticate a request.

### Recovery credentials

- An OIDC sign-in within ten minutes allows a member to generate,
  replace or revoke their single active [personal recovery token](auth-oidc.md#personal-recovery).
  A token expires after 1, 7, 14 or 30 days. The browser combines 16
  interaction samples with 32 random bytes from Web Crypto. The server
  mixes the digest with independent randomness. Raw movements and timing
  stay in the browser.
- The stored hash binds the token to the account, issuer, subject,
  administrator status, client ID, groups policy and public origin.
  Redemption checks the last verified group snapshot, requires a
  signed-out browser on the configured origin and pauses after eight
  failed attempts for a live token within a 15-minute window. The token
  is consumed in the transaction that creates the one-hour session.
- A recovery session can continue ordinary work. It cannot extend its
  lifetime, issue credentials, change security settings, approve new
  devices or manage the provider. A change of issuer, subject or
  administrator status on the user record revokes pending personal
  recovery tokens and active recovery sessions for that account.
- The deployment-wide [break-glass administrator token](deployment-vercel-neon.md#admin-token-recovery)
  works only when the operator explicitly enables it. It has no personal
  account, browser retention settings or provider editing rights.
- Identity claim codes link a platform principal to a signed-in account.
  They are single-use, hashed and rate limited, expire after 15 minutes
  and cannot be used to sign in.

### Provider administration

The deployment pins the issuer and callback. An OIDC administrator
must start a [provider change](auth-oidc.md#changing-the-identity-provider)
within ten minutes of signing in. A separate, one-use verification
requires the same browser, issuer and subject, both groups under the
proposed policy, and the current settings revision. Verification expires
after ten minutes. An unsuccessful trial leaves the active settings intact.

ContextShare encrypts overrides with AES-256-GCM using a key derived from
`PCP_INSTANCE_SECRET` and authenticates the issuer and callback as
associated data. Preserve the secret separately from the database.
Unreadable overrides disable provider sign-in and personal recovery.
`PCP_OIDC_USE_ENV=1` selects the deployment configuration explicitly
and disables edits. Removing it makes the stored configuration active again
if it can be read.

A verified change invalidates pending OIDC logins. Changing either group
signs out all other browsers. Changing either group or the client ID
also revokes all unused personal recovery tokens. A secret-only change
keeps existing browser sessions and recovery tokens.

## Service Credentials and Turn Grants

- Channel plugins use `pcps_` service credentials (salted scrypt hash, shown
  once, admin-minted, revocable). They are accepted only on
  `/api/v1/service/*`, never as admin, UI login or agent recording token.
- Each credential may assert only principals under its configured prefixes.
- Owner-bound channels (openclaw-pcp `ownerBoundChannels`, e.g.
  OpenClaw-WeChat) trust only the exact pinned `ownerPrincipals`; the pin is
  linked to the owner by the operator, never by a claim in that channel. Any
  other principal there is treated as unlinked (home session only).
- What a turn may read is a server-side grant (readable session set, TTL,
  bound to the credential and the OpenClaw session key). Plugins never pass
  session ids they want to read beyond that set; models never see a grant.
- Group turns read only the group's own session; unlinked direct chats read
  only their own session. Writes go only to the grant's home session.
  See [service-sync.md](service-sync.md).

## PCP Broker (AstrBot)

- The broker binds loopback only (it refuses other addresses) and must never
  be published or tunnelled. It alone holds the OpenClaw gateway token and
  its broker credential, as mounted secret files.
- AstrBot holds only the ingress credential and its signing key. PCP accepts
  a turn only with both, a fresh timestamp (±120 s) and an unseen nonce and
  platform message; otherwise `401`. `astrbot:` principals exist only behind
  such a stamp; channel credentials can never assert them.
- The agent (`relay` / `relay-owner`) and the readable sessions are decided
  by PCP from the attested sender, before the message text is read. Groups
  never read outside the group's own session.
- Broker grants are read-only for the OpenClaw plugin (the broker's
  delegate) and end with the turn. See [broker.md](broker.md).

## Projects and Sync

- Project, workspace and session-context writes from agents and plugins need a
  **global** scoped token with `manage_projects` (reads: `read_all` or
  `manage_projects`). Folder and session tokens, service credentials, session
  recording tokens, web sessions and the admin token are refused on
  `/api/v1/manager/projects*`, `/manager/sessions/by-key/:key/context`,
  `/merge-messages` and `/manager/merge-tasks*`.
- `manage_projects` is never implied for a token minted before v0.2.2.
- In the web UI, members see projects they own or that contain a visible
  session. Their access to the project's sessions remains limited to
  visible sessions. They can create projects and edit projects and
  workspaces they own. Cookie-authenticated changes require CSRF checks.
- Merge tasks store both versions. ContextShare never sends the content to a model.
- These writes never delete rows or change message content.

## Token Rules

- Deploy initialization or first-run setup creates the legacy
  administrator credential. It works only while break-glass access
  is enabled.
- Administrator and session recording tokens are stored as salted hashes.
  Validation of a recording token checks its hash, revocation, expiration
  and session scope.
- Keep plaintext credentials out of logs. A generated first-login admin
  token is printed once during initialization. Protect those logs and
  rotate the token after first use. Operator-supplied and Settings-managed
  tokens must never be printed.

## AI Boundaries

AI session tokens can:

- Append messages to their assigned session.
- Suggest a session title only when the token allows it.

AI session tokens cannot:

- Create, rename, list, or archive topics.
- Access another session.
- Edit or delete messages.
- Provide topic fields in append requests.

## Tokens vs message content

- Access tokens are credentials for **transport only**. They must never become
  archived message content and are never included in exported session JSON or in
  generated copy-paste fallback prompts. Only the MCP/direct upload prompt — which
  the admin intentionally copies once — contains the visible one-time token.
- `strict` mode controls **conversation-content fidelity** (how exactly visible
  message text is preserved), not token handling. Strict export reproduces stored
  message text exactly and may contain secrets if the user recorded them; the UI
  warns about this. It never exposes the access token.

## No automatic continuous recording from prompt-only agents

Copy-paste fallback prompts never ask an agent to "keep recording future
messages" or to upload. Continuous recording only happens when an agent has an
explicit HTTP/MCP tool and the admin chose a direct/MCP prompt.

## Message Records

Messages are append-only for AI tokens; corrections are appended as new messages
with `role: "correction"` or `role: "system"`. A human admin (UI token) may edit
or delete messages to fix wrongly-recorded/imported entries, which is audited.
AI session tokens cannot rewrite or delete messages, manage topics, move
sessions, or search other sessions.

## Audit Events

The app records events for topic creation, session creation/archive, token creation, message append, and AI title suggestions.

## Secrets

Do not commit:

- `.env` files with real values
- Neon connection strings
- `PCP_INSTANCE_SECRET`
- UI tokens
- Session tokens
- `PCP_OIDC_CLIENT_SECRET` or any other deploy env value

Commit only placeholder examples such as `.env.example`.

## Diagnostics

The footer's **Server status** link opens `/server-status` before and
after setup. Anyone can check the installed version and whether setup
has completed. A failed status check offers a retry and hides database
initialization. Restrict access to a new deployment while completing
first-run setup.

Debug mode starts enabled on a fresh installation. The first OIDC
administrator sign-in or successful use of the break-glass admin token
turns it off. Later sign-ins preserve the administrator's choice. Use
**Settings → Admin Settings → Deployment → Debug mode** only for the
duration of troubleshooting.

While debug mode is on, the public setup and login APIs can reveal
configuration issues, including variable names. They omit secret values.
The public Server status page shows only setup and sign-in information.
Signed-in users can open **Settings → Health & diagnostics** for the
installed version and scoped event log. Personal accounts can also check
their own [session health](session-health.md). Enabled Search installations
show [index coverage](scoped-search.md) under the same permissions as Search.
Only authenticated administrators can see detailed probes, database
counts, migrations and feature information under **Deployment diagnostics**.
With debug off, `/api/v1/diagnostics` returns the installed version
and a disabled flag to signed-in users. The authenticated event log
continues to enforce resource visibility independently. If the server
cannot read the debug policy, it withholds diagnostic details.

Keep operational errors useful by recording the affected action, the
component and a safe cause. Exclude secrets, tokens and request bodies
from error details. See [TODO.md](TODO.md) for further hardening.

## Execution grants and media

Broker execution grants are retired. Channel identity and context
permissions grant access to authorized data only. Retire legacy execution
runners separately.

Media is private even for publicly shared sessions. PCP checks session or grant
authorization on every content request; hashes are storage identifiers only.
Only sanitized images are stored; no EXIF/GPS originals or user-supplied SVG.
The optional nginx internal location cannot be requested directly. Native
upload queues contain private image source bytes and must remain mode 600.

Session search is a human UI endpoint, not an agent tool. The app applies current
PostgreSQL session visibility before ranking, then checks it again before returning
IDs, current titles and bounded excerpts from live PostgreSQL rows. Project tags
use project visibility; task names are admin-only. Search terms appear in the
results-page URL (including browser history and potentially proxy logs). The local OpenSearch index contains private transcripts;
protect its host directory and backups like the database. Never publish the search
or embedding service ports. Only the profile image URL is passed to the browser,
with no referrer, and only when supplied by a verified identity token.

## Local plugin connections

Instance credentials are separate from browser, session and manager credentials.
They can pull their own settings, report structured diagnostics, append their
owner's authorized device-bound sessions and read the owner's active non-group sessions. They
cannot edit desired settings, create topics, issue shell commands or install code.
Tokens are random 256-bit secrets, hashed remotely and stored privately locally.
Browser enrollment/revision edits/revocation are owner-scoped and CSRF protected.

Connection credentials carry an explicit purpose. Upload access is limited to the
owner's device-bound sessions. Enrolled plugins and helpers can resume owned
sessions without a per-session grant. Manual resume tokens remain transcript-only,
one-session and short-lived. A temporary Codex activity grant lets a second
device report progress. The original device retains the permanent upload
and Approval binding. To record new work on a second device, resume in a
new session.
Credentials expire, installed clients rotate them
with a compare-and-swap update, and manual credentials cannot extend themselves.
The standalone OAuth device flow encrypts its pending credential, throttles
polling, and atomically claims the credential once; revoked or expired instances
fail authentication before any session lookup.

Device binding uses a ten-minute browser approval link and a separate device poll
secret. The device generates the instance secret locally and sends only its hash.
The browser cannot retrieve that secret. Approvals require OIDC, CSRF, a live link,
and an atomic pending-to-approved transition. A claimed poll is rejected on replay. A client recovers a lost response by
checking in with the locally persisted secret activated during approval. Link codes stay in the URL fragment,
then tab storage through sign-in; API submissions use POST bodies. Names are
self-reported and the page asks users to approve only a connection they initiated.

## Task context and writer separation

The [session lifecycle](session-lifecycle.md) separates upload authority, an
exclusive 65-second writer lease, and short-lived context-read grants. Synced
account devices automatically share owned task, ancestor and immediate sibling
history. Explicit subtree restrictions take precedence. Session-scoped credentials
do not inherit this default.
Every read checks current ownership, policy, hierarchy, source membership,
connection/account validity and the active run. Context tokens cannot write and
are never returned in model-visible hook output. Group/foreign/unowned sources
are excluded. SQL INSERT guards fence legacy transcript ingestion on managed
sessions. Revocation cannot erase context already delivered to an agent.

Delegation completion requires the creating session's active writer lease on
the original account upload connection. The server checks recorded creator,
owner, session-to-task pairs and current placement. Only verified delegation
edges participate in recursive archival. Context readers, other workers and
manual task membership confer no completion permission.

## Approval boundary

The read-only device capability check returns the effective account
setting and supported contract before a writer exists. The plugin rejects
redirects, incompatible contracts and mismatched device identities. It
generates instructions locally and never treats remote text or a release
URL as a command. An update notice cannot grant installation or hook trust.

Only the signed-in owner of both the task and session can decide. A group,
an administrator reading another account, a scoped recording token and the
legacy UI token cannot act for the owner. Decision calls require the original
account upload grant, immutable native binding and active run. The service
rechecks current scope, credential status and expiry. Use short redacted
summaries. Pattern checks cannot identify every secret. Notifications carry
a generic authenticated link and never accept choices. Treat every response
as data, preserve native consent and stop for local reconciliation if delivery
is uncertain. See [the protocol](protocol-connections.md#approval-decisions).

Only an OIDC owner may opt into automatic decisions for that account.
New normal questions use the policy version active when the revision is
saved. Ties, security or destructive changes, explicit manual review and
required text stay open. Changes never settle an earlier pending question.
Every automatic answer follows the same claim and acknowledgment protocol.
It grants no native permission or authority to another account.

Every question revision is immutable. Opening a page, selecting a past
revision or requesting a branch never selects an answer. Both the CLI
and server enforce page size, content and pin checks. The CLI accepts
only explicitly selected sibling HTML files. An API response cannot
supply a local filename. Each project folder and preview read checks the
original owner's current access. Where a task supplies the folder project,
reads and later page uploads require that same active project, its original
ownership status and the explicit task link. Unowned legacy projects
require a current administrator who owns both the question and task.
A transfer or loss of access hides the folder. Earlier project links in
approval history continue to require direct ownership. The owner can
confirm the destination of a task-only folder in the browser. This
requires a fresh scope check and CSRF validation, preserves prior
revisions and cannot move an existing link. The HTML viewer uses an isolated frame
with scripting and networking disabled. Only use fictional preview data.

The latest message link carries only a question ID. On each open, a single
database snapshot checks the browser session, account membership, task,
project, device binding and current session visibility before returning one
recorded message. This read also works for a visible closed question. It
cannot read an archived, locked, group or reassigned session. It issues no
agent grant and never copies the message into a notification or decision.

## Browser import credentials

The [ChatGPT userscript](chatgpt-import.md) v1.2.0 connects to ContextShare
over HTTPS. [Web plugin pairing](protocol-connections.md#web-plugin-pairing)
registers the SHA-256 digest of a credential generated by the browser.
The script manager stores the credential after the claim succeeds. Keep
the public origin secure through every proxy. The server permits HTTP
only for matching loopback development origins.

The verification URL contains only the request ID. Confirm the destination
account and enter a code only from your own ChatGPT tab. Approval requires
OIDC and CSRF protection. Recovery sessions and emergency administrator
tokens cannot approve. A separate device code lets the requesting browser
claim approval once within ten minutes. The server rechecks the approving
session and account access before activating the 30-day credential.

The `chatgpt:import` bearer token can submit a batch and revoke itself.
It grants no member, agent or device access. It cannot read sessions,
look up message positions, edit tasks, change rules or approve requests.
Signing out cancels an unclaimed approval. An activated token remains
independent of the sign-in session. Revoke it in **Settings → Connections**
if the browser is unavailable. A token cannot identify the ChatGPT
account. Use separate profiles and pause sync before switching accounts.

Imports include the visible title, project label and rendered text in the
open conversation. Redaction filters catch common credential formats but
cannot detect arbitrary private information. Never open confidential chats
with import enabled unless the destination account may store them. Site
administrators can read sessions under the normal access policy. Grouped
tasks can be discoverable through existing context-sharing policies.

The signed-in history importer validates the same bounded message schema
before sending a batch. It requires CSRF and checks the exact active OIDC
session and membership again inside the write transaction. The browser
reads the selected export locally. Only the selected branch’s visible text
and supported metadata enter requests. Source resume links are derived
from the private conversation mapping and shown to the owner only.

## Private project instructions and task files

The Rules library rechecks personal sign-in, CSRF, group, preferences,
project identity, task ancestry and ownership. Every draft and publication
has a separate revision. Historical snapshots stay out of automated
delivery. Path filters cannot authorize a reader. Import only reviewed,
secret-free Markdown and preserve the original files.

Global rules belong to one owner. They do not expand task access. Copying
an eligible instruction creates a private draft from the stored content.
The writer must have received a matching offer to record a condition check.
Application reports also require an acknowledged instruction in the same
run and task. Current authorization gates history, including session moves,
archiving, policy changes and project detachment. Keep evidence short and
free of secrets or transcripts. A writer report cannot prove a tool ran.

An Approval demo pins the task file ID, version and SHA-256 digest. Opening
it checks the current owner, session, project, task, component access and
the exact reference in the approval history. The selected question reads
its own demo revisions for thumbnails. Opening a pinned page skips the
folder listing. JSON examples use a fixed React renderer with text fields.

HTML source stays inside the private file API as JSON or a forced text
download. The viewer parses a detached template and rebuilds only allowed
HTML tags and attributes, with no URL or navigation targets. An empty
iframe sandbox gives the result an opaque origin. A restrictive document
policy blocks scripts, network access, forms, embeds and base changes.
The frame receives no credentials, messages or project data. Native controls
operate within the frame and reset when the preview closes.

The [Artifacts](components/artifacts.md) editor accepts small private text
files on a dedicated bind. Importing a selected document fills the local
draft. Only an explicit save sends text. Historical reads and restores
require the current file owner and task, even after task transfer. A
restore accepts a version number and verifies its stored bytes. Git stays
the main repository. Device tokens, arbitrary host paths and edits to
existing attachment blobs remain unavailable.

Task version edits require a reviewed row revision and current owner or
administrator access. They apply only the fields shown in the editor.
Links, ownership, placement, session bindings and permissions stay intact.
Session health suggestions carry no authority to close a task.

## Notifications and storage settings

Private inbox links require access to their source. Reading an alert cannot
approve a decision. Dispatch rechecks subscriptions and current access.
Decision reminders omit prompt text. SMTP is opt-in and requires proof of
control of each recipient mailbox. Changing a target invalidates its proof.
Only a signed-in administrator can configure or test the shared sender. The app checks approved hostnames, rejects non-public IPv4
answers, connects to a checked address and verifies TLS against the hostname.
Keep the instance secret stable and limit additional SMTP hosts to trusted
operators. Never log verification codes, passwords or device keys.

Only personal administrators can request host mappings and capacity through
Artifacts settings. File listings omit host paths and filesystem capacity
for all roles. The storage endpoint accepts no caller-supplied paths.

## Local initiation

PCP supplies data to a locally initiated session. A copied task ID is a
reference, never an execution grant. The server refuses local launch tickets
and broker execution. The updated Codex adapter has no web listener and
prints transcript helper results to standard output. Retire running legacy
helpers independently. Approvals do not expand local tool privileges.

## Task decisions and local maintenance

Only the registered upload writer for the current task can record an
applicability decision. A read grant cannot submit decisions. Every refresh
rechecks ownership, publication, device policy and scope. The owner can
approve a timed exception in a CSRF-protected personal session. A session
change, revocation or expiry stops the exception. Decision data contains
no executable condition language.

An all-drives maintenance project describes matching on its own device.
It grants no filesystem permissions and performs no disk scan. The
registration signal is a hash bound to the active enrollment. It cannot
authorize a connection, cross-device continuation or private Rules link.
Existing account access policies still control visibility of recordings.

## Context retrieval feedback

A retrieval ID identifies one delivery. It grants no access. The plugin
must still authenticate as the original account device with a current
upload connection and live writer for the same session, run and task.
Feedback checks the owner's group membership, current sharing scope and
receipt binding. An acknowledgement only confirms the sections reported
by the plugin and present in the response. A rule vote additionally
requires a matching applied candidate in the delivered manifest. The
server never accepts free-text feedback. Neither read grants nor browser
credentials authorize this write. Statistics and Rules history exclude
inaccessible sessions.
