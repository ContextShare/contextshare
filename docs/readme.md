# Personal Context Protocol — Documentation

Start with the [component catalog](components/index.md) for ownership, current
features and proposed repositories. See the [minimal core roadmap](plans/minimal-core-roadmap.md) for the current
product boundary and the proposed migration from repository instructions to
conditional rules. See [task-centric agent collaboration](plans/task-centric-collaboration.md)
for the task and session model.
The guide below describes the current implementation.

Approval uses the existing PostgreSQL database and account sign-in.
See [decision endpoints](protocol-connections.md#approval-decisions)
and [rollback](migrations.md).

## Start Codex from the sprint board

On a Linux desktop with a paired PCP Codex plugin, sync enabled, Node 18.19+
and `x-terminal-emulator`, run the companion from this checkout:

```sh
node adapters/codex/bin/pcp-launcher.mjs "$PWD"
```

Pass additional trusted Git checkout directories as arguments. The launcher
matches the primary project to a local Git origin. Unmatched tasks open in a
private task directory. Keep the command running in your desktop session.
The Codex CLI must support app-server thread creation and item injection.
Windows requires `codex.exe` and Windows Terminal (`wt.exe`); experimental.

Open **Projects**, allow local network access if prompted and select the play
icon on an unassigned task, or **Start local Codex** in its details. This opens
a new interactive thread attached to the task. It sends no model prompt.
If the terminal fails, reopen the named thread in Codex. The helper accepts
requests only from the configured PCP origin on `127.0.0.1:17643`. Stop it
to disable detection. No inbound LAN port or browser-stored plugin token is needed.

## Reopen an existing Codex thread

The launcher also identifies the local device to the Board. In task details,
click a matching session row to open its original chat in Codex Desktop.
Allow the browser to open Codex if prompted. If device detection is
unavailable, use **Open in Codex** on the machine shown in the row.
Rows with a desktop link and no cross-device prompt also open Codex
directly. **View session** always opens the PCP recording.
A desktop link needs the original local thread and a registered `codex://`
handler. It sends no prompt and cannot grant access to a PCP recording.

## Overview

PCP is a Vercel + Neon Postgres web app for scoped AI session recording.
Humans create topics and sessions; AI agents record messages into assigned
sessions using only a recording URL + access token.

The [AstrBot relay](broker.md) preserves group speaker IDs in recalled
history. Historical private context can be backfilled into its linked PCP session
for OpenClaw recall across the owner's connected channels.

Open **Components** to the left of search for [Approvals](components/approval.md),
[Stats](components/stats.md), [Search](scoped-search.md),
[Artifacts](components/artifacts.md) and [Conditional Rules](components/rules.md).
The Stats forest puts unfinished branches above their roots, completed
branches below and shared context on dotted or dashed lines. Choose a
task to inspect its links and open its inherited prompt in Rules.

**Find on page** highlights rendered text. With Search enabled, the same
box also lists visible OpenSearch sessions. **Search all** opens the index
dashboard and full workspace for project tags, task names and session
content. Try `project:pcp task:"Fix login" device:laptop timeout`. When editing private
notes in Artifacts, find searches only the open page.
See [search deployment](deployment-docker-compose.md).

Global sync tokens need **Manage projects** for project/task registration.
Version 0.4.4 fixes the token form permission being discarded by API validation;
create a replacement token after upgrading.

To [resume on another device](session-lifecycle.md#resume-on-another-device),
copy a resume prompt into a fresh connected chat. PCP uses the same task,
an independent destination session and read-only source context.
For agent handoffs use the task ID and keep separate writers.

The [session lifecycle](session-lifecycle.md) implements generated session/task
names, exclusive writer leases, verified sync and shutdown, and automatic parent
goals with read-only sibling history in the bound Codex plugin. Sharing is on by
default for synced account devices. See [task context](task-context.md)
for the authorization design and remaining work.

---

## Quick Deploy

See [Deployment: Vercel + Neon](deployment-vercel-neon.md) or
[Deployment: Docker Compose](deployment-docker-compose.md).

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | Neon/Postgres connection string |
| `PCP_INSTANCE_SECRET` | Yes | Random secret, 32+ characters |
| `PCP_APP_URL` | Yes | Your app's public URL (`https://<app>.vercel.app`). Bark loads the site icon from `/apple-icon.png` on this HTTPS origin. |
| `PCP_ADMIN_TOKEN` | No | 32+ character admin/reset token. Leave unset for zero-config first login |

See [Admin Token Recovery](deployment-vercel-neon.md#admin-token-recovery)
for lost-token recovery and the three credential sources (deploy / env / user).

---

## Admin UI Instructions

1. **Login** at `/login` with the UI token generated during deploy initialization.
2. **Dashboard** (`/dashboard`) — every session has a URL (`?session=<id>`). The
   left nav shows topics as collapsible groups and sessions nested underneath.
   Create topics/sessions one-click; right-click or long-press to manage them.
3. **Session workspace** — header shows session title, recording mode toggle
   (Wild/Exact), the public/private toggle, and action buttons (Edit, Token,
   Import Token, Export Token, Tokens manager, Public toggle, Remove).
4. **Trash** — archiving moves a topic/session to the Trash section. Restore
   or permanently delete from Trash. Empty Trash bulk-deletes all archived items.
5. **Settings** (`/settings`) — set your own admin token (stops per-deploy rotation).
   Rotation is disabled while `PCP_ADMIN_TOKEN` is configured.
6. **Projects** (`/projects`) — one project per repository across machines,
   with its git remotes, a workspace per machine (Windows, Linux host, remote
   Linux, macOS, OpenClaw container) and a "how to start dev here" snippet for
   each, the sessions of the project, and sync conflicts to review or hand to
   an AI merge. See [projects.md](projects.md).

The top navigation shows **Sessions** (the dashboard) and **Projects** to every
signed-in user, plus **Tokens** and **Settings** to admins; on phones these are
in the menu button.

---

## Agent API Instructions

Agents need only a **Recording URL** and an **Access Token** — no app URL,
session ID, topic ID, API route, or payload schema needed separately.

### Discovery

Fetch the recording URL (or the protocol endpoint) to learn upload routes:
```bash
curl "https://<domain>/r/<sessionId>"
```
The response includes `routes`, `schemas` (JSON schema URLs), `allowed_actions`,
`limits`, `recording_mode` + `guidance`, and `existing_message_count`.

### Recording

Authenticate every write with:
```http
Authorization: Bearer <access-token>
```

| Route | Method | Description |
|---|---|---|
| `read_messages` | GET | Read all already-recorded messages (scoped to token) |
| `record_messages` | POST | Append messages (1–50 per request) |
| `record_compact` | POST | Store a durable summary (never replaces raw messages) |
| `ingest_any` | POST | Forgiving parser: JSON, `<PCP_INGEST>`, `<PCP_COMPACT>`, ChatML, transcript |

### JSON Schemas

Machine-readable payload specs at:
- `GET /api/v1/agent/schema/message`
- `GET /api/v1/agent/schema/compact`
- `GET /api/v1/agent/schema/ingest`

Use **only** these definitions. Do not search the web for "Personal Context
Protocol" — the name has been reused by unrelated projects and web results are wrong.

### Token Modes

The workspace offers three token-creation modes:
- **Token (blue)** — standard recording instruction
- **Import (violet)** — agent recalls ALL past conversation from its own context
  and uploads to PCP, then records follow-ups
- **Export (amber)** — agent reads ALL PCP history first, then records new
  context, chat history, and media URLs going forward

Full agent instructions: [docs/agent-instructions.md](agent-instructions.md)
Full API reference: [docs/protocol.md](protocol.md)

---

## Migrate and Updates

- [Migrations Guide](migrations.md) — how schema migrations are applied
- [Data Model](data-model.md) — all tables, columns, constraints, relations
- [Version History](versions/v0.1.14.md) — per-release change notes

Migrations are idempotent and data-preserving. The deploy initialization script
(`scripts/deploy-init.js`) and the runtime bootstrap (`ensureDatabaseSchema`)
both apply the full schema, so fresh installs and upgrades converge.

---

## Export / Import Data

### Export

`GET /api/v1/export` (UI token) exports topics, sessions, messages, tokens
(hashes only), compactions, events, and the app instance as JSON.

### Import

`POST /api/v1/sessions/:id/import` (UI token) accepts a pasted agent fallback
block — agent-wrapper JSON, `{ messages }`, `<PCP_INGEST>`, `<PCP_COMPACT>`,
ChatML arrays, or a raw transcript. Already-recorded messages are skipped
(role + content dedup), so re-pasting always merges cleanly.

The session workspace has an **Import panel** (terminal-style paste box) below
the messages for this fallback path.

---

## TODO and Versions

- [TODO](TODO.md) — owner-visible future work
- [Per-release notes](versions/v0.1.14.md) — detailed change notes by version

---

## Legacy Documentation

- [Protocol Spec](protocol.md) — full API reference (all endpoints)
- [Data Model](data-model.md) — database schema reference
- [Security Model](security.md)
- [Logging](logging.md) — diagnostic message format
- [Migrations Guide](migrations.md) — Drizzle migration workflow

## Local Jenkins deployment

The full stack can run locally with code pulled from GitHub main on push
webhooks. [Jenkins runbook](deployment-jenkins.md) covers private env setup, versioned
images, backups, tests, and the verified Neon-to-local import. The Neon
source is retained; the local runtime keeps its PostgreSQL data in a host
bind mount (`PCP_POSTGRES_DATA_DIR`).

Verified administrator DMs can recall all active PCP sessions. Group replies
remain restricted to their own conversation. Existing OpenClaw transcripts can
be replayed through the [PCP plugin backfill tool](https://github.com/ContextShare/contextshare/blob/main/adapters/openclaw/README.md#historical-backfill)
with stable turn IDs and the same redaction and retry path as live sync.

## AstrBot execution and image history (0.4.0)

Verified owner DMs and explicitly selected groups can use OpenClaw execution
through PCP grants. Manage access in the agent dashboard `/adapters`. Groups
start empty. Image/GIF turns reach the model and appear in authorized PCP history.
See [release details](versions/v0.4.0.md) for storage, limits and deployment.

### Voice and isolated group actions (0.4.1)

AstrBot transcribes voice through the local Whisper container and PCP stores
the normalized voice attachment alongside its transcript. `/adapters` creates
restricted agents for explicitly allowed groups; `pcp_execute` runs commands
in a networkless, non-root container with a per-chat workspace. Group access
starts empty. See `versions/v0.4.1.md` for limits and deployment.

## Outbound multimedia (0.4.2)

OpenClaw MEDIA directives and structured attachments now pass through the
PCP broker as recorded bytes, then become real AstrBot Image/Record/Video
components. PCP saves the assistant attachments before delivery and records
signed adapter-accepted/failed receipts. Media-only replies work; missing files
or rejected storage report failure. Limit: four files, six MiB total.
Local files must be inside the responding agent's workspace. This path needs
the inline-media OpenClaw gateway patch and AstrBot relay plugin 0.3.0.

## Delegated coding progress (0.4.3)

After a broker agent spawns an OpenCode ACP run, openclaw-pcp registers a
durable observer before the initial turn closes. The observer sleeps between
checks, reports progress about once per minute and persists completed/blocked
results to PCP. AstrBot polls signed work updates and sends them to the original
platform destination; the cursor survives restart. Destinations are derived
from the verified stamp, never from model text. Terminal text is saved to the
conversation. This continuation does not widen tool or PCP history permissions.

Owner policy may allow sessions_yield together with sessions_spawn. The parent
may yield while monitoring continues; a queued acknowledgement is not completion.
The active model/permission failure is reported as a blocker. Jobs have a six-hour
monitoring limit and updates are accepted for registered work for 24 hours.

Session settings provide JSON file download/upload in the backend OpenSearch
session-document format. The clipboard action opens a paste-recording dialog.
See [session files](session-files.md) for the format and merge behavior.

## Local Codex instances

PCP Settings includes installed plugins, observed versions/capabilities and
pull-only sync settings. Successful browser approval returns to this list, briefly
highlights the added instance once, and lists instances by latest check-in. Local Codex hooks/watchers keep model and reasoning local
to each profile or session while syncing transcripts; the server stores sync settings,
receipts and diagnostic codes.
Plugin archives are published from version tags through GitHub Releases. Server
changes deploy from `main` through the existing Jenkins pipeline. See the
[Codex 0.4.14 release guide](releases/codex-0.4.14.md) for installation and limitations.

Open **Components → Approvals** to review a [waiting request](approval-adapter.md).
**Approve all recommended** previews the eligible choices in the current filter.
Confirm the list to apply them. Open **Components → Stats** for the task forest.
Tap a point to see recorded rounds and the latest session signal.
On phones, longer sessions extend farther within each generation.
Under **Session analytics** compare personal sessions, then choose **View timeline** to [inspect actions](components/stats.md)
on the session clock. The report includes project trends, action and token
charts and a paged session table. Profile keeps basic session counts and
account controls. Use [Conditional Rules](components/rules.md) for a task’s
inherited instructions, [Search](scoped-search.md) for OpenSearch status and
[Artifacts](components/artifacts.md) for the file explorer and storage map.
See [session health](session-health.md) to interpret activity and turn signals.

Codex 0.4.14 can report timings, tool categories and provider token counts
after device opt-in. Model and reasoning settings stay local. During first
setup a signed-in user approves the device and the plugin stores its private
credential without manual copying. Existing connections survive upgrades. Marketplace-only
installs can run `pcp-instance.mjs login --base <PCP-origin>` from the plugin bundle.
The standalone `pcp-sync.mjs` helper supports browser pairing, verified upload,
and owner-authorized transcript handoff without an editor plugin.

### Plugin update alerts

Open **Settings > Connections**. Starting in PCP 0.4.20, an **Outdated** badge
and a download link appear when a plugin or standalone helper last reported a
version below the release advertised by your PCP server. An offline instance
can still show the badge. Manual credentials, expired or disconnected instances,
and connections that have never reported a version are excluded.

For push alerts, open **Settings > Bark notifications**, choose **Edit** on
each phone that should receive them, select **Plugin update available**, and
click **Save device**. The next outdated check-in creates one alert per instance
and release, shared across subscribed devices. Publishing a GitHub tag alone
does not change the version advertised by the server.

Updates are manual. Follow the download link, verify and install the package,
then restart Codex or the helper. The badge clears after the updated instance
checks in. For example, a connection reporting 0.4.4 will show **Download 0.4.5**
when the server recommends 0.4.5.

## Approval inbox

Open **Approvals** after signing in. Search by question, task or device,
review one decision, or preview eligible defaults. Check **History** for
acknowledgments. See the [board guide](components/approval.md#open-the-pilot)
and [Codex command](approval-adapter.md).
