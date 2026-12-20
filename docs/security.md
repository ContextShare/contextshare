# Security Model

PCP limits what an AI session token can do, and (since v0.2.0) which human
can see which session.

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

- People sign in with Casdoor OIDC (authorization code + state + nonce + PKCE
  S256). ID tokens are verified against the issuer's JWKS (asymmetric
  algorithms only), issuer, audience, expiry and nonce. See
  [auth-oidc.md](auth-oidc.md).
- Sign-in requires `PCP_OIDC_REQUIRED_GROUP`; `PCP_OIDC_ADMIN_GROUP` members are
  admins. Groups are re-read at every login.
- Missing OIDC configuration disables sign-in (fail closed).
- Browser sessions are server-side (`web_sessions`, hashed ids, 12-hour TTL),
  regenerated on every login, in `__Host-` HttpOnly/Secure/SameSite=Lax
  cookies. Cookie-authenticated writes need the `X-PCP-CSRF` header.
- Admins see all sessions. Other members see only sessions they own or whose
  principal is linked to them; unowned and group sessions are admin-only;
  everything else returns 403.
- The single admin token is a break-glass path, disabled unless
  `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.
- Claim codes (identity linking) are single-use, expire after 15 minutes, are
  stored only as SHA-256 hashes, are rate limited per user, and grant nothing
  outside the signed-in web UI.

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
- On the web UI, non-admins see only projects they own or that contain a
  session visible to them, and only those sessions. Creating or editing
  projects, workspaces, session-project links, conflicts and merge requests is
  admin-only and CSRF-checked.
- Merge tasks only store both versions; PCP never sends content to a model.
- These writes never delete rows or change message content.

## Token Rules

- UI token (break-glass admin token) is created during deploy initialization or fallback setup. It only opens the UI while `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.
- Session tokens are generated per session.
- Token values are stored as salted hashes.
- Session token validation checks token hash, revocation flag, expiration field, and session scope.
- Plaintext tokens must not be logged or returned after creation, except the PCP-generated zero-config first-login admin token. That generated token is printed once in build/start logs and must be changed immediately after first login. User-supplied admin tokens and Settings-rotated tokens must never be printed.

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

Errors and logs must include:

1. Consequence
2. Module/process
3. Cause

Shape:

```text
Unable to append messages: AI session recording / append message transaction - session lookup failed
```

Future hardening work is tracked in [TODO.md](TODO.md).

## Execution grants and media

Adapter execution requires signed platform identity, current operator policy,
exact agent-bound live grant and tool allowlist. Group rules require isolated
agent workspaces; group PCP context remains group-only. Policy changes take
effect at the next tool request. Native HTTP routes retain their default deny.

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

The latest message link carries only a question ID. On each open, a single
database snapshot checks the browser session, account membership, task,
project, device binding and current session visibility before returning one
recorded message. This read also works for a visible closed question. It
cannot read an archived, locked, group or reassigned session. It issues no
agent grant and never copies the message into a notification or decision.

## Private project instructions and task files

The Rules library rechecks personal sign-in, CSRF, group, preferences,
project identity, task ancestry and ownership. Every draft and publication
has a separate revision. Git mirrors never execute or enter automatic
delivery. Path filters cannot authorize a reader. Import only reviewed,
secret-free Markdown and preserve the original Git checkout.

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
control of the signed-in account email. Changing the address invalidates
that proof. The app checks approved hostnames, rejects non-public IPv4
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
