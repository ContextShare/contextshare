# ContextShare

ContextShare lets you pick up a task in another AI tool or on another
device. Keep the goal, decisions and recorded conversations together on
the task. Give a connected agent the task ID and it can read the brief
and history you’ve authorized.

[Connect an agent](docs/adapter-install.md) | [Resume a task](docs/session-lifecycle.md#resume-on-another-device) | [Deploy](#deploy) | [Documentation](https://contextshare.github.io/contextshare/) | [Community proposal](docs/community.md)

## What you can do

| When you need to… | Start here |
| --- | --- |
| Pick up work on another device | Put the next step in the [task brief](docs/task-context.md). Check that the last session [finished syncing](docs/session-health.md) before relying on its transcript. |
| Keep a decision from coming up again | Record the decision and its reason in the brief. For a recurring instruction, publish a [conditional rule](docs/components/rules.md) with the circumstances in which it applies. |
| Limit access to private work | Review **Context access** on the task. Choose which connections can read its history or disable sharing for the branch. [Access policies](docs/task-context.md#when-a-session-moves) apply separately from recording. |
| Find sessions with high token use | In [Stats](docs/components/stats.md), sort **Compare sessions** by **Input tokens**. Review [context retrieval](docs/components/stats.md#context-use) separately to see which requests returned the most bytes. |

<a id="sync-your-claude-or-any-agent-context-across-devices"></a>

## Hand off a task

1. [Connect your tools](docs/adapter-install.md) on both devices to the same
   account and enable sync. The guide covers Claude Code, OpenCode and other adapters.
   For [Codex](adapters/codex/README.md), restart the app and review the
   ContextShare hooks after installing or upgrading.
2. Open the taskboard, select the task and save a short handoff. For example,
   “We chose email recovery because the old device may be lost. Next, check
   that each recovery link works only once.”
3. Choose **Copy task ID** and give the ID to the agent you start on the
   other device. Each agent writes to its own session. ContextShare checks
   the agent’s access on each read.

To continue a particular conversation, follow the
[recording resume guide](docs/session-lifecycle.md#resume-on-another-device).
The destination can read the selected history. Files, running tools, shell
state and turns still offline stay on the original device. For the exact
provider thread, use [native resume](docs/adapter-install.md) on that device.

## What’s included

The standalone app includes the taskboard, [projects](docs/projects.md),
session recording and export, shared task briefs, keyword search, messaging
and notifications. In **Settings → Projects** you can link repositories
and workspaces across machines and review unassigned tasks and sessions.

The [published build](docs/deployment-jenkins.md) adds five
[optional components](docs/components/index.md). Check **Settings →
Component Settings** for tools enabled on your server and account.

- Use [Approvals](docs/components/approval.md) to answer a running agent’s
  question or [compare HTML previews](docs/approval-adapter.md#attach-an-html-preview).
  Local permission prompts stay on the device.
- Write [Conditional Rules](docs/components/rules.md) with a summary,
  condition, scope of change and Markdown action. An agent checks the
  condition, carries out an applicable action and reports what it did.
  Export the rules with their trigger counts and reported uses.
- Use [Artifacts](docs/components/artifacts.md) to keep private task notes
  and browse attachments. Keep project files in version control.
- [Search](docs/scoped-search.md) adds ranked and semantic session results.
  Try `project:pcp task:"Fix login" device:laptop timeout` in **Search all**.
  In the private notes editor, find stays on the device.
- [Stats](docs/components/stats.md) compares recorded time and token use
  across sessions. Device reports require opt-in. Missing counts stay
  unmeasured. Response bytes alone cannot establish token savings, and
  [cost estimates](docs/components/stats.md#efficiency) depend on the rates you enter.

## Help test handoffs across tools

An agent reads an approved color, sees an unchanged brief, then receives
a correction. Can it use the new color, run the required check exactly
once and leave a private sibling task alone?

The [community proposal](docs/community.md) describes a common way to
test that handoff across adapters. The [first benchmark](docs/components/context-benchmark.md)
compares full history with selective reads and conditional rules. It
specifies how to count failed attempts and missing measurements.

## Recording and privacy

Signed-in members organize sessions into topics. Site administrators can
see all sessions. Other members see their own sessions and those linked
to their [verified platform identities](docs/auth-oidc.md#identity-claims).
Making a recording public gives anyone with its link read-only access
at `/s/<sessionId>`. Review the [security model](docs/security.md) before sharing.

### Import and export

Under **Settings → Connections**, install the [ChatGPT web plugin](docs/chatgpt-import.md).
Choose **Sync → Bind** in the chat and confirm the short code in ContextShare.
The browser can sync one conversation or work through the sidebar oldest
first. Check the receipt beside each chat. You can also import an export file.

For other sessions, use **Import / Export**. If the agent cannot upload,
ask it for a `<PCP_TRANSCRIPT>` block. **Wild** allows redaction and
**Strict** can include secrets. Review the text before using the clipboard
button beside **Session settings** to paste it. Export a session as Markdown
or [JSON](docs/session-files.md).

### Direct integrations

The [recording API](docs/protocol-recording.md)
pairs a recording URL with a revocable token for one session. Store the
token in the integration’s private configuration and keep it out of chats.
Agents can read that session, append messages and add summaries. They
cannot manage topics or change recorded messages. ContextShare audits
edits and deletions by authorized users.

The recording URL serves Markdown instructions or JSON with `?format=json`.
Clients can upload Markdown with `### @user` and `### @assistant` sections or
structured JSON. Use `ingest-dry-run` to validate a payload before saving it.
Fetch a recorded transcript at `/r/<sessionId>/transcript` with the session
credential. See the [API reference](docs/protocol.md) for access requirements.

## Deploy

Use [Vercel + Neon](docs/deployment-vercel-neon.md) for managed hosting or
[Docker Compose](docs/deployment-docker-compose.md) to run the app with
PostgreSQL on your own host. Include the [shared UI library](#local-development)
in the checkout. Both options use the following settings.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Postgres connection string (Neon, or the Compose `db` service) |
| `PCP_INSTANCE_SECRET` | Random secret, 32+ characters |
| `PCP_APP_URL` | The app’s public HTTPS origin |
| `PCP_ADMIN_TOKEN` | Optional 32+ character break-glass admin token. Only usable while `PCP_BREAK_GLASS_ADMIN_LOGIN=1`. |
| `PCP_OIDC_ISSUER`, `PCP_OIDC_CLIENT_ID`, `PCP_OIDC_CLIENT_SECRET`, `PCP_OIDC_REDIRECT_URI`, `PCP_OIDC_REQUIRED_GROUP`, `PCP_OIDC_ADMIN_GROUP` | [Casdoor OIDC sign-in](docs/auth-oidc.md) requires all six settings. |
| `PCP_BREAK_GLASS_ADMIN_LOGIN` | Set to `1` only to re-enable the legacy admin-token login in an emergency. |

### Option A — Vercel + Neon (recommended)

[![Deploy to Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FContextShare%2Fcontextshare&envDescription=Add%20Neon%20database%20and%20environment%20variables%20after%20deployment)

1. Click **Deploy to Vercel** and import this repo.
2. Create a Neon project and copy the Postgres connection string.
3. Set the environment variables above in the Vercel project.
4. Deploy. The build initializes the database and prepares the emergency administrator credential.
5. Open **Server status** in the footer to check initialization and sign in
   with Casdoor. The first successful administrator sign-in switches debug
   mode off. Administrators can enable it again in **Settings → Admin Settings → Deployment**.
   An admin token works only when `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.

### Option B — Docker Compose

1. Configure the environment variables above, including the OIDC settings.
2. Run `npm run docker:up` on your host to build the image, start Postgres
   and initialize the app.
3. Check **Server status** and sign in with Casdoor.

## Account security

**Profile → Security** shows remembered devices and personal recovery options.
Generate and save a one-use recovery token while Casdoor is available.
A remembered browser can stay signed in for up to three days after activity
and must authenticate again within 30 days. Administrators can also verify
client and group changes here. The deployment controls the issuer and callback.

Use **Server status** in the footer to check initialization and sign-in.
Open **Settings → Health & diagnostics** for the installed version, personal
session health, search index coverage and the event log. Administrators can
inspect deployment checks when debug mode is enabled.

## Admin Token Recovery

Use [personal recovery](docs/auth-oidc.md#personal-recovery) for your own
account. For emergency access to the deployment, follow the
[admin token recovery guide](docs/deployment-vercel-neon.md#admin-token-recovery).
Enable `PCP_BREAK_GLASS_ADMIN_LOGIN=1` only for the repair. After verifying
OIDC sign-in, sign out, remove the flag and redeploy.

`PCP_ADMIN_TOKEN` takes precedence over a token saved in Settings. Without
either, each deployment generates a fresh token and prints it once in its
private logs. Protect the logs and rotate any exposed credential.

## Local Development

At the start of every agent session, check the connected project’s current
[Conditional Rules](docs/components/rules.md#decide-which-rules-apply) in
ContextShare before starting work. Review the conditions for your task and
the files you plan to change. Record **Apply** or **Skip** with what
you observed in this session, then refresh the
[current task context](adapters/codex/README.md#session-lifecycle-and-task-context)
to read the applicable instructions.

The [ContextShare CDK](https://github.com/ContextShare/contextsharecdk)
provides shared React controls and build checks. Initialize the pinned
`lib/` submodule after cloning and after pulling a CDK update.

```bash
git submodule update --init --checkout -- lib
```

Review source and write tests in the checkout. Use the
[Jenkins push workflow](docs/deployment-jenkins.md#main-job) for builds,
migrations and tests. Match the Jenkins result to the pushed commit.

## Token Model

### Human sign-in (v0.2.0+)

[Casdoor OIDC](docs/auth-oidc.md) authenticates people. A single-use claim
code can link a platform identity to your account. Agent credentials cannot
sign anyone into the web app.

### UI/admin token (break-glass)

ContextShare stores a salted hash in PostgreSQL. The emergency token works
only while [break-glass login](docs/auth-oidc.md#break-glass-admin-login)
is enabled. An environment override prevents rotation in Settings.

### AI session access token

A session token appears once with its recording URL. The server stores a
salted hash and a lookup prefix. Choose `1h`, `24h`, `7d` (the default),
`30d` or `never` at creation. Legacy tokens without an expiry stay valid
until revoked. Tokens can optionally suggest a title for their session.

For [project and task registration](docs/projects.md), a global sync token
needs **Manage projects**. Keep that credential separate from session tokens.

## Documentation

- [Published documentation](https://contextshare.github.io/contextshare/)
- [Component catalog](docs/components/index.md) and [roadmap](docs/plans/minimal-core-roadmap.md)
- [Protocol specification](docs/protocol.md) and [data model](docs/data-model.md)
- [Vercel deployment guide](docs/deployment-vercel-neon.md) and [Docker Compose setup](docs/deployment-docker-compose.md)
- [Security model](docs/security.md) and [recording instructions for agents](docs/agent-instructions.md)
- [Codex setup](adapters/codex/README.md) and [waiting for a decision](docs/approval-adapter.md)
- [Open work](docs/TODO.md)

## Local Jenkins deployment

Pushes to GitHub `main` trigger Jenkins. The release job deploys the
full application after its checks pass.
The [Jenkins runbook](docs/deployment-jenkins.md) covers private settings,
versioned images, backups, tests and the verified import from Neon. The
deployment retains the Neon source and stores PostgreSQL data on the host
under `PCP_POSTGRES_DATA_DIR`.

## AstrBot chat and media

The [AstrBot relay](docs/broker.md) preserves speaker IDs in group history.
Verified administrator DMs can recall all active PCP sessions. Group replies
remain restricted to their own conversation. Existing OpenClaw transcripts can
be replayed through the [PCP plugin backfill tool](adapters/openclaw/README.md#historical-backfill)
with stable turn IDs and the same redaction and retry path as live sync.

The broker supports chat, scoped context retrieval and media history.
Execution grants are retired for every account and group. Update all
gateways to the read-only plugin and stop any legacy execution runners.

## Outbound multimedia (0.4.2)

OpenClaw MEDIA directives and structured attachments now pass through the
PCP broker as recorded bytes, then become real AstrBot Image/Record/Video
components. PCP saves the assistant attachments before delivery and records
signed adapter-accepted/failed receipts. Media-only replies work. Missing files
or rejected storage report failure. Each reply supports up to four files
and six MiB in total.
Local files must be inside the responding agent's workspace. This path needs
the inline-media OpenClaw gateway patch and AstrBot relay plugin 0.3.0 or later.

The [OpenClaw extension](adapters/openclaw/README.md) and
[AstrBot relay](adapters/astrbot/README.md) in version 0.4.0 preserve structured
messages and transcripts. Linked private OpenClaw conversations can opt in
to recording tool timings and reported model usage in Stats.

## Bark notifications

Under **Settings → Notifications**, add a Bark device key, select events and
send a test. PCP can send silent notifications for lost session connections,
completed turns, task creation, renames, moves, and changes to task details
such as deadline, importance, and stage. Test and event pushes use the site's
icon when `PCP_APP_URL` points to a public HTTPS deployment.

Codex reports turn completion when the Stop hook provides a turn identity.
See [live presence](adapters/codex/README.md#live-presence) for how the
watcher verifies activity on Windows and Linux. OpenCode reports
presence through its PCP presence plugin. After a successful test, turn off
matching notifications in the legacy Bark plugin to avoid duplicate pushes.

## Delegated coding progress (0.4.3)

After a broker agent spawns an OpenCode ACP run, openclaw-pcp registers a
durable observer before the initial turn closes. The observer sleeps between
checks, reports progress about once per minute and persists completed/blocked
results to PCP. AstrBot polls signed work updates and sends them to the original
platform destination. The cursor survives restart. Destinations are derived
from the verified stamp, never from model text. Terminal text is saved to the
conversation. This continuation does not widen tool or PCP history permissions.

Owner policy may allow sessions_yield together with sessions_spawn. The parent
may yield while monitoring continues. Wait for the final result before closing the job.
The active model/permission failure is reported as a blocker. Jobs have a six-hour
monitoring limit and updates are accepted for registered work for 24 hours.

## Codex device enrollment

Follow the [plugin setup guide](adapters/codex/README.md).
The plugin runs on your device and connects through browser approval.
You control which devices can sync from **Settings → Connections**. See
[the original enrollment release](docs/releases/codex-0.4.4.md) for the
history of installed device settings.

## Contributors

- **Nesbitt-bot** created and implemented the project.
- **Trance-0** contributed agent guidelines and architectural guidance.

## License

MIT
