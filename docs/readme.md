# Getting started with ContextShare

ContextShare keeps a task’s goal, decisions and recorded sessions together.
You can continue the work in another AI tool or on a second device.

## Hand off a task

1. [Connect both tools](adapter-install.md) to the same account and enable
   sync. After installing or upgrading the Codex plugin, restart Codex and
   review its hooks.
2. Select the task on the board. In the brief, record the decision, why
   it matters and what the next agent should do. Review **Context access**
   and check [session health](session-health.md) before relying on a recording.
3. Choose **Copy task ID** and give the ID to the agent on the other device.
   Ask it to summarize the decision and next step before it starts work.

Each agent writes to a separate session. The connected Codex plugin starts
with the current task. It can request [other history](task-context.md#retrieval-levels)
as needed. Each read requires permission. To continue one conversation,
[resume its recording](session-lifecycle.md#resume-on-another-device).
Files, running tools and offline turns stay on the original device.

## Find the right tool

The standalone app includes the taskboard, [projects](projects.md),
sessions and keyword search. Check **Settings → Component Settings** for
[optional components](components/index.md) enabled on your account.

| Goal | Where to start |
| --- | --- |
| Answer an agent’s question | Review a [waiting request](approval-adapter.md) in **Approvals**. Local permission prompts stay on the device. |
| Apply a recurring instruction | In [Conditional Rules](components/rules.md), describe what to do, when it applies and what can change. [Verify a session](components/rules.md#verify-a-session) to see which conditions the agent checked and which actions it reported. |
| Keep a private task note | Open [Artifacts](components/artifacts.md) and select the task. |
| Find a past conversation | In [Search all](scoped-search.md), try `project:pcp task:"Fix login" device:laptop timeout`. |
| Understand context use | Compare sessions in [Stats](components/stats.md#context-use). The report distinguishes response bytes, client acknowledgments and reported token counts. |

## Help compare handoffs

An agent remembers the old answer after the team changes its decision.
Can a second tool pick up the correction and perform the right check?
The [community proposal](community.md) describes what tools could agree
on. Try the [three-turn benchmark](components/context-benchmark.md#first-replay)
with a synthetic task and share the outcome without exposing private work.

## Recording and import

To bring in an existing conversation, use [ChatGPT import](chatgpt-import.md)
or **Session settings → Import / Export** for a [JSON file](session-files.md).
For a pasted transcript, review the text for secrets and choose the clipboard
button beside **Session settings**. Keep exported files private.

For a direct integration, issue a recording URL and revocable access token
for one session. Store the token in the client’s private configuration.
The public `/r/<sessionId>` endpoint returns Markdown instructions by
default. Append `?format=json` for the structured routes, schemas and limits.
Use `Authorization: Bearer <access-token>` to read that recording, append
messages or add a summary. See [recording endpoints](protocol-recording.md)
and the [API reference](protocol.md).

## Deploy and sign in

Choose [Vercel with Neon](deployment-vercel-neon.md) or
[Docker Compose](deployment-docker-compose.md). Configure PostgreSQL,
the public origin and [all six OIDC values](auth-oidc.md#environment-variables).

| Setting | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `PCP_APP_URL` | Public HTTPS origin |
| `PCP_INSTANCE_SECRET` | Stable random secret of at least 32 characters, identical across replicas |
| `PCP_OIDC_ISSUER`, `PCP_OIDC_REDIRECT_URI` | Provider issuer and registered callback URL |
| `PCP_OIDC_CLIENT_ID`, `PCP_OIDC_CLIENT_SECRET` | Application credentials |
| `PCP_OIDC_REQUIRED_GROUP`, `PCP_OIDC_ADMIN_GROUP` | Member group and additional administrator group |

Check **Server status** and sign in at `/login`. Set up
[personal recovery](auth-oidc.md#personal-recovery) while the provider is
available. [Emergency administrator login](auth-oidc.md#break-glass-admin-login)
is disabled unless `PCP_BREAK_GLASS_ADMIN_LOGIN=1`.

For upgrades and operations, see the [Jenkins runbook](deployment-jenkins.md),
[migrations](migrations.md), [data model](data-model.md), [security model](security.md)
and [diagnostic logs](logging.md).

## Connected tools

Review installed plugins, sync settings and last check-in under
**Settings → Connections**. The Codex plugin can report tool timings
and provider token counts after you opt in on the device. Model and
reasoning settings stay local.

For OpenClaw and AstrBot, the [broker guide](broker.md) describes chat,
media and scoped history. Group replies stay within their conversation.
Use the read-only plugin and stop any legacy execution runners.

### Plugin update alerts

Open **Settings → Connections**. An **Outdated** badge
and a download link appear when a plugin or standalone helper last reported a
version below the release advertised by your PCP server. An offline instance
can still show the badge. Manual credentials, expired or disconnected instances,
and connections that have never reported a version are excluded.

For push alerts, open **Settings → Notifications → Bark**, choose **Customize** on
each phone that should receive them, select **Plugin update available**, and
click **Save device**. The next outdated check-in creates one alert per instance
and release, shared across subscribed devices. Publishing a GitHub tag alone
does not change the version advertised by the server.

Downloads and installation require your explicit permission. Follow the
download link, verify and install the package, then restart Codex or the
helper. For [Codex](releases/codex-0.4.31.md), review the hooks on each
device. The badge clears after the updated instance checks in.

## Approval inbox

Open **Approvals** after signing in. Review one decision or preview
eligible recommendations. Use **Revision** to see past options, comments
and pinned examples. Check **History** for acknowledgments. Open
**Approval folder** to find the pages by question ID. For a folder
without a project, [confirm its project](components/artifacts.md#approval-previews)
once you have checked the destination. See the
[board guide](components/approval.md#open-the-pilot)
and [Codex command](approval-adapter.md).
