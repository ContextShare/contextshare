# ContextShare

Vercel + Neon Postgres web app for scoped AI session recording.

The [ContextShare plugin for Codex](adapters/codex/README.md) checks the
connected account at startup and on each prompt. With Approvals enabled,
the agent asks for input on the [decision board](docs/components/approval.md)
and continues independent work. It requests permission before installing a
new release. Review the plugin hooks in Codex after upgrading from PCP.
See [waiting in Codex](docs/approval-adapter.md) for setup and recovery.

The [AstrBot relay](docs/broker.md) preserves group speaker IDs in recalled
history. Historical private context can be backfilled into its linked PCP session
for OpenClaw recall across the owner's connected channels.

A clean checkout builds standalone. Run `git submodule update --init --checkout -- lib`
for the shared [UI library](https://github.com/ContextShare/contextsharecdk).
The [published application](docs/deployment-jenkins.md) adds five separately
maintained packages with their own pages, routes and workers.

Select the ContextShare icon to open the taskboard when signed in. The header
shows shortcuts as space permits. Open the grid button (**All** on phones)
for recent pages, [Approvals](docs/components/approval.md),
[Stats](docs/components/stats.md), [Search](docs/scoped-search.md),
[Artifacts](docs/components/artifacts.md) and [Conditional Rules](docs/components/rules.md).
In Conditional Rules, select a project to see **New task defaults**.
Choose a linked task in the same selector to inspect its decisions.
The Stats forest puts unfinished branches above their roots, completed
branches below and shared context on dotted or dashed lines. Choose a
task to inspect its links and open its inherited prompt in Rules.

**Find on page** highlights rendered text. With Search enabled, the same
box also lists visible OpenSearch sessions. **Search all** opens the index
dashboard and full workspace for project tags, task names and session
content. Try `project:pcp task:"Fix login" device:laptop timeout`. When editing private
notes in Artifacts, find searches only the open page.
See [search deployment](docs/deployment-docker-compose.md).

Try the sample project on the home page. To bring in browser conversations,
see [ChatGPT import](docs/chatgpt-import.md). To compare designs with a
reviewer, [attach a small HTML page](docs/approval-adapter.md#attach-an-html-preview)
to each approval option. Each version stays in its private approval folder.

Global sync tokens need **Manage projects** for project/task registration.
Version 0.4.4 fixes the token form permission being discarded by API validation;
create a replacement token after upgrading.

[![Deploy to Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FContextShare%2Fcontextshare&envDescription=Add%20Neon%20database%20and%20environment%20variables%20after%20deployment)

[Documentation](https://contextshare.github.io/contextshare/) | [Components](docs/components/index.md) | [Roadmap](docs/plans/minimal-core-roadmap.md) | [API Spec](docs/protocol.md) | [Vercel Deploy](docs/deployment-vercel-neon.md) | [Docker Compose](docs/deployment-docker-compose.md)

[Resume on another device](docs/session-lifecycle.md#resume-on-another-device) with an independent writer on the same task and read-only access to the selected source.
For a handoff to another agent, give it the task ID and keep each writer separate.

See [session lifecycle and task context](docs/session-lifecycle.md) for automatic
Codex naming, repository assignment, writer leases, verified sync, published
goals and scoped parent/sibling history search.

## What It Does

ContextShare stores AI conversation context in user-managed topics and sessions.

- Admin users create topics and recording sessions in the web UI (one click, no
  naming required — defaults are generated and duplicates auto-suffixed). The
  ChatGPT-style nav shows topics as collapsible groups with nested sessions, plus
  an Uncategorized group for sessions with no topic. Right-click or long-press an
  item to remove it.
- Each session produces a **recording URL + access token** pair — and that pair
  is the whole handoff. The recording URL serves a self-contained, human-readable
  markdown instruction page (JSON descriptor via `?format=json`), so the prompt
  you give an agent is two lines: the URL and the token.
- The wire format is a **raw markdown transcript** (`### @user` / `### @assistant`
  sections) in both directions: agents POST it to record, and pull
  `/r/<sessionId>/transcript` to load recorded context on another device. No JSON
  escaping, human-reviewable end to end; JSON remains accepted for structured
  clients.
- Agents append messages to their assigned session only, or send a compaction
  when full upload is impossible. They never manage topics. Tokens are scoped to
  one session and append-only, and the instruction page says so — which is what
  lets cautious agents pass their own safety screening instead of refusing.
- **Projects** group sessions by repository across machines (OpenClaw
  containers, Linux, Windows, macOS): git remotes, a workspace per machine with
  a start-dev snippet, and a sync conflict policy (latest plugin timestamp
  wins, losing edits kept for review or an AI merge). Open a definition
  from the gear on its sprint board project group. Use **Settings → Projects**
  to browse [all definitions and review unassigned tasks and sessions](docs/projects.md).
- The admin dashboard previews sessions, events, token status, and exports;
  tokens can be revoked from a modal, and a session can be made public for a
  read-only shared view at `/s/<sessionId>`.
- For agents that **cannot or will not upload**, the session **Import / Export**
  panel generates copy-paste fallback prompts (Wild = redaction allowed, Strict =
  exact preservation) that ask the agent only to produce a review-able
  `<PCP_TRANSCRIPT>` markdown block — no token, no upload, no JSON — which the
  human pastes back into the Import box. Agents with a PCP MCP/tool integration
  get a direct-upload (MCP) prompt instead. Export recorded sessions as a
  round-trippable markdown transcript (`.md`) or PCP JSON (`.json`), and validate
  fallback payloads with the `ingest-dry-run` endpoint.

## Sync your Claude (or any agent) context across devices

The first-class flow this project targets: continue one piece of work across
devices and assistants with minimal typing.

1. In the dashboard, create a session and click **Generate token**. The copied
   block is a minimal two-step prompt containing only the recording URL and the
   token.
2. **Device A** — paste that block into Claude (Code, chat, or any web-capable
   agent). It fetches the URL, reads the instructions there, and records the
   conversation as a plain markdown transcript you can review in the dashboard.
3. **Device B** — tell the agent to continue:

   ```text
   Load my prior context from my self-hosted PCP notebook, then continue the work:
   GET https://<domain>/r/<sessionId>/transcript
   Authorization: Bearer <access-token>
   ```

   The transcript it fetches is the context — human-readable, and re-importable
   anywhere.
4. **Offline / restricted agents** — use the Import/Export panel's Wild/Strict
   prompt instead; the agent outputs a `<PCP_TRANSCRIPT>` block you paste into
   the Import box yourself. Same format, no credentials involved.

## Deploy

PCP ships two fully supported, equally maintained deployment paths. They produce
the same app and use the same idempotent schema bootstrap — pick whichever fits
your hosting. **Vercel + Neon is recommended** for a hosted, zero-ops setup;
**Docker Compose** is the equal alternative for self-hosting or local runs.

Both require the same environment variables:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Postgres connection string (Neon, or the Compose `db` service) |
| `PCP_INSTANCE_SECRET` | Random secret, 32+ characters |
| `PCP_APP_URL` | Your app's public URL (optional; the request origin is used otherwise) |
| `PCP_ADMIN_TOKEN` | Optional 32+ character break-glass admin token. Only usable while `PCP_BREAK_GLASS_ADMIN_LOGIN=1`. |
| `PCP_OIDC_ISSUER`, `PCP_OIDC_CLIENT_ID`, `PCP_OIDC_CLIENT_SECRET`, `PCP_OIDC_REDIRECT_URI`, `PCP_OIDC_REQUIRED_GROUP`, `PCP_OIDC_ADMIN_GROUP` | Casdoor OIDC sign-in (all required; sign-in is disabled otherwise). See [docs/auth-oidc.md](docs/auth-oidc.md). |
| `PCP_BREAK_GLASS_ADMIN_LOGIN` | Set to `1` only to re-enable the legacy admin-token login in an emergency. |

### Option A — Vercel + Neon (recommended)

1. Click **Deploy to Vercel** and import this repo.
2. Create a Neon project and copy the Postgres connection string.
3. Set the environment variables above in the Vercel project.
4. Deploy. The build initializes the empty database and creates the admin credential.
5. Open **Server status** in the footer to check initialization and sign in
   with Casdoor. The first successful administrator sign-in switches debug
   mode off. Administrators can enable it again in **Settings → Deployment**.
   An admin token works only when `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.

Full guide: [Deployment: Vercel + Neon](docs/deployment-vercel-neon.md).

### Option B — Docker Compose

1. Set the environment variables above (or run `npm run docker:up`, which generates a
   local `.env` with sensible defaults, including a Postgres `db` service).
2. `npm run docker:up` builds the image, starts Postgres, initializes the app, and
   prints the first-login token when `PCP_ADMIN_TOKEN` is unset.
3. Log in the same way as Option A.

Full guide: [Deployment: Docker Compose](docs/deployment-docker-compose.md).

## Account security

**Profile → Security** shows remembered devices and personal recovery options.
Generate and save a one-use recovery token while Casdoor is available.
A remembered browser can stay signed in for up to three days after activity
and must authenticate again within 30 days. Administrators can also verify
client and group changes here. The deployment controls the issuer and callback.

The homepage renders this file from the installed release. Use **Server status**
in the footer for initialization, sign-in status and the link to your sessions.
Open **Settings → Health & diagnostics** for the installed version, personal
session health, search index coverage and the event log. Administrators can
inspect deployment checks when debug mode is enabled.

## Admin Token Recovery

The admin credential has one of three sources, with precedence **environment > user > deploy**:

- **deploy** — if you set neither of the below, PCP generates a token during deploy initialization and prints it once in build/start logs. A **fresh token is generated on every deploy**, so the previous deploy token stops working — never reuse an old one. While a deploy token is in use, the dashboard shows a warning banner prompting you to set your own.
- **env** — set `PCP_ADMIN_TOKEN` (32+ chars) and redeploy. The env var owns the credential, overrides any generated token, stops per-deploy rotation, and is never printed in logs.
- **user** — after login, use **Settings** to set a custom token. That marks the credential user-managed so deploys stop rotating it. Settings rotation is disabled while `PCP_ADMIN_TOKEN` is configured because the env var owns the credential.

If you entered the wrong password: find the current token in your **most recent** deploy logs (banner containing `Admin token:`), or set `PCP_ADMIN_TOKEN` and redeploy. The login page links to the [admin token recovery guide](https://contextshare.github.io/contextshare/deployment-vercel-neon.html#admin-token-recovery).

## Local Development

The [ContextShare CDK](https://github.com/ContextShare/contextsharecdk)
provides shared React controls and build checks. Initialize the pinned
`lib/` submodule after cloning and after pulling a CDK update.

```bash
git submodule update --init --checkout -- lib
npm install
cp .env.example .env.local
npm run db:migrate
npm run dev
```

Run checks:

```bash
npm run typecheck
npm run test:run
npm run build
```

## Token Model

### Human sign-in (v0.2.0+)

- People sign in with Casdoor OIDC. Members of the admin group see every
  session; other members see the sessions they own or have claimed with a
  single-use claim code. See [docs/auth-oidc.md](docs/auth-oidc.md).

### UI/admin token (break-glass)

- Disabled unless `PCP_BREAK_GLASS_ADMIN_LOGIN=1`; then it unlocks the admin UI
  and protected admin API routes.
- Stored as a salted hash in Postgres.
- Generated during deploy initialization when `PCP_ADMIN_TOKEN` is not configured; the generated first-login token is printed once in build/start logs.
- Can be rotated from the Settings page after login.

### AI session access token

- Generated per session and shown once, paired with the session's recording URL.
- Stored as a salted hash with a token prefix for lookup.
- Scoped to exactly one session.
- Expiration is chosen at creation: `1h`, `24h`, `7d` (default), `30d`, or
  `never`. Expired or revoked tokens are rejected; tokens created before
  expiration existed are treated as never-expiring.
- Can append messages, record compactions, and optionally suggest its session
  title. Cannot manage topics.

## Documentation

Published docs: https://contextshare.github.io/contextshare/

Key local docs:

- [Protocol Spec](docs/protocol.md)
- [Data Model](docs/data-model.md)
- [Vercel Deployment Guide](docs/deployment-vercel-neon.md)
- [Docker Compose Deployment](docs/deployment-docker-compose.md)
- [Security Model](docs/security.md)
- [AI Agent Instructions](docs/agent-instructions.md)
- [TODO](docs/TODO.md)

Local docs build:

```bash
cd docs
pip install -r requirements.txt
sphinx-build -b html . _build/html
```

## Contributors

- **Nesbitt-bot**: Project author and implementation
- **Trance-0**: Agent guidelines and architectural guidance

## License

MIT



## Local Jenkins deployment

The full stack can run locally with code pulled from GitHub main on push
webhooks. [Jenkins runbook](docs/deployment-jenkins.md) covers private env setup, versioned
images, backups, tests, and the verified Neon-to-local import. The Neon
source is retained; the local runtime keeps its PostgreSQL data in a host
bind mount (`PCP_POSTGRES_DATA_DIR`).

Verified administrator DMs can recall all active PCP sessions. Group replies
remain restricted to their own conversation. Existing OpenClaw transcripts can
be replayed through the [PCP plugin backfill tool](adapters/openclaw/README.md#historical-backfill)
with stable turn IDs and the same redaction and retry path as live sync.

## AstrBot chat and media

The broker supports chat, scoped context retrieval and media history.
Execution grants are retired for every account and group. Update all
gateways to the read-only plugin and stop any legacy execution runners.

## Outbound multimedia (0.4.2)

OpenClaw MEDIA directives and structured attachments now pass through the
PCP broker as recorded bytes, then become real AstrBot Image/Record/Video
components. PCP saves the assistant attachments before delivery and records
signed adapter-accepted/failed receipts. Media-only replies work; missing files
or rejected storage report failure. Limit: four files, six MiB total.
Local files must be inside the responding agent's workspace. This path needs
the inline-media OpenClaw gateway patch and AstrBot relay plugin 0.3.0 or later.

The [OpenClaw extension](adapters/openclaw/README.md) and
[AstrBot relay](adapters/astrbot/README.md) in version 0.4.0 preserve structured
messages and transcripts. Linked private OpenClaw conversations can opt in
to recording tool timings and reported model usage in Stats.

## Bark notifications

Bark is the first AGENTS.md plugin capability moving into PCP. Under
**Settings → Bark notifications**, add a Bark device key, select events, and
send a test. PCP can send silent notifications for lost session connections,
completed turns, task creation, renames, moves, and changes to task details
such as deadline, importance, and stage. Test and event pushes use the site's
icon when `PCP_APP_URL` points to a public HTTPS deployment.

Upgrade the PCP Codex plugin to 0.4.4 to report bound sessions. Codex reports
turn completion where the Stop hook provides a turn identity. Continuous
Codex presence requires a verified Linux thread writer. OpenCode reports
presence through its PCP presence plugin. After a successful test, turn off
matching notifications in the legacy Bark plugin to avoid duplicate pushes.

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
See [session files](docs/session-files.md) for the format and merge behavior.

Codex installed-instance settings and verified transcript sync are available in
the [0.4.4 plugin release](docs/releases/codex-0.4.4.md). PCP stores sync settings
and context; the authenticated local plugin runs all agent work. Model and reasoning
remain unknown to PCP and controlled by each local profile or session.

[Codex 0.4.4](docs/releases/codex-0.4.4.md) connects through a browser approval link
at installation, with no manual credential copy. Approval returns to Settings,
where the new instance is highlighted once and instances are ordered by last activity.
