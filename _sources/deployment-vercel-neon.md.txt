# Deploy ContextShare on Vercel and Neon

## Requirements

Use a GitHub checkout with the pinned `lib/` submodule, a Vercel project,
a Neon Postgres database and an OIDC application. The repository requires
Node.js 20 or newer for local checks.

## Deploy

1. Create the Neon database. Keep its connection string private and use
   a separate database for previews or development.
2. Choose a stable public HTTPS origin. Register that origin followed by
   `/auth/callback` with the OIDC provider. Give the first administrator
   both the required and administrator groups.
3. Import the repository at [Vercel](https://vercel.com/new). Ensure the
   build checkout includes `lib/`. Configure the variables below for the
   appropriate deployment environment.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string |
| `PCP_INSTANCE_SECRET` | A stable private random secret, at least 32 characters, shared by all replicas and the notification worker |
| `PCP_APP_URL` | The public HTTPS origin, such as `https://context.example.org` |
| `PCP_OIDC_ISSUER` | Provider's HTTPS issuer |
| `PCP_OIDC_REDIRECT_URI` | Exact callback URL, such as `https://context.example.org/auth/callback` |
| `PCP_OIDC_CLIENT_ID` | Registered application client ID |
| `PCP_OIDC_CLIENT_SECRET` | Matching private client secret |
| `PCP_OIDC_REQUIRED_GROUP` | Group for all members |
| `PCP_OIDC_ADMIN_GROUP` | Additional group for administrators |

Generate the instance secret once with `openssl rand -hex 32`. Back it up
securely outside the database. Replacing it can make saved OIDC overrides,
Bark keys and SMTP credentials unreadable.

## First run and Server status

Deploy with the production variables available to the build. With a working
database, `scripts/deploy-init.js` installs the schema, records the app
version and prepares the emergency administrator credential. The homepage
uses the README from that build.

Open **Server status** in the footer or visit `/server-status`.
**App initialized** means setup has completed. If setup is pending,
`/login` links here. Restrict access to the new site during initial setup
and select **Initialize database** only on a confirmed first run. A failed
probe presents **Check again**. Fix database connectivity or deployment
configuration before retrying.

Sign in at `/login` with the OIDC administrator account. The first
administrator sign-in turns off debug mode. The status page stays
available. If needed, an administrator can enable **Settings → Admin
Settings → Deployment → Debug mode**. This allows configuration hints
in the public setup and login APIs and detailed probes for administrators
in **Settings → Health & diagnostics**. Disable it
after troubleshooting. Turning debug back on cannot reopen first-run setup.

## Account recovery and provider changes

- Sign in through OIDC and set up a [personal recovery token](auth-oidc.md#personal-recovery)
  under **Profile → Security**. Keep it in a password manager. During a
  provider outage, use `/login?method=recovery` from a signed-out browser.
  A token works once and gives one hour of access.
- Use [Remember this device](auth-oidc.md#remembered-devices) on a private
  browser for up to 72 hours of inactivity and at most 30 days before the
  next provider sign-in. A fixed sign-in lasts 12 hours.
- An administrator can [change the client and groups](auth-oidc.md#changing-the-identity-provider)
  after a recent provider sign-in. Changes require verification in the
  same browser. Changing a group ends all other browser sessions.
  Changing a group or the client ID revokes all personal recovery tokens.
- Keep the six deployment values valid even after saving an override.
  The issuer and callback are pinned to the deployment. Before changing
  either or rotating the instance secret, verify **Restore deployment
  settings** under **Profile → Security → Identity provider (OIDC)**.

If a saved override cannot be read or the saved client no longer works,
verify the deployment credentials, groups, issuer and callback. Set
`PCP_OIDC_USE_ENV=1` and redeploy to force the deployment configuration.
Provider editing is disabled while this switch is set. The override stays
in the database. Removing the switch reactivates it or blocks sign-in if
it still cannot be decrypted. Resolve the underlying issue before removing
the switch.

## Admin token recovery

The deployment-wide break-glass token is normally disabled, even if the
build printed one. An operator can enable it temporarily when regular
sign-in is unavailable. It does not provide personal Profile security
controls.

1. Set `PCP_BREAK_GLASS_ADMIN_LOGIN=1`. For a known credential, set
   `PCP_ADMIN_TOKEN` to a new private random value of at least 32
   characters. Redeploy and use `/login?method=admin`.
2. Repair the deployment and test OIDC in a separate browser. Sign out
   of the emergency session, remove the break-glass flag and redeploy.
3. Confirm that admin-token login is disabled. The presence of
   `PCP_ADMIN_TOKEN` alone does not enable this login.

The initializer selects the first applicable credential source.

| Source | Behavior |
|---|---|
| Environment | `PCP_ADMIN_TOKEN` overrides stored values. Settings rotation is disabled while it is configured. |
| User | A token set in **Settings → Admin Settings → Admin token** during break-glass access persists across deployments while the environment value is absent. |
| Deploy | Without either source, each successful deploy initialization generates a fresh token and prints it once in that run's logs. Only the latest one works. |

Protect build and startup logs. First-run initialization through **Server
status** can also display a newly generated token once. Store it securely
before navigating away. To replace a generated token, use **Admin token**
during a break-glass login. Removing an environment token and redeploying
can generate a different credential. Operator-supplied and Settings-managed
tokens are never printed.

## Docker Compose Alternative

[Docker Compose](deployment-docker-compose.md) builds the versioned app
image and runs Postgres locally. Use the same OIDC and recovery guidance.

## Local Development

Initialize the pinned [ContextShare CDK](https://github.com/ContextShare/contextsharecdk)
before building, including for a standalone core or Docker build. For a
hosted build, enable Git submodule checkout or run the first command in
the checkout step. The app compiles the CDK with its own React and Tailwind.

```bash
git submodule update --init --checkout -- lib
npm install
cp .env.example .env.local
```

For local OIDC testing, set `DATABASE_URL` to an isolated development
database and configure the same variables listed above in `.env.local`.
Use the local origin and register the matching callback. Plain HTTP for
OIDC URLs is allowed only on loopback. Start the app with `npm run dev`
and open Server status to run setup.

## Verify

Run checks against a disposable database. The build can initialize the
database and rotate a deploy-generated credential.

```bash
npm run typecheck
npm run test:run
npm run build
```

Check `GET /api/v1/health` for `status` equal to `ok` and the expected
release version. The `database` field reports `pending` because this
route checks the process. Verify setup separately on `/server-status`,
then sign in and confirm the administrator can open **Profile → Security**.

For core 0.4.62, confirm migrations 063 and 064 have run before opening
the new Rules and Stats reports. A site administrator can configure the
email sender in **Admin Settings → Outgoing email**. Each recipient
verifies its own address under **Settings → Notifications**. Review
[notification setup](notifications.md) before enabling mail.

Deploy core 0.4.74 with CDK 0.4.6 before publishing Conditional Rules
0.4.11. The earlier Rules 0.4.10 package works throughout the upgrade.
Then deploy core 0.4.75 with CDK 0.4.7 before publishing the
[packages that share the byte formatter](deployment-jenkins.md#controller-source-and-private-env).
For Rules 0.4.18, deploy core 0.4.83 with CDK 0.4.10 first. The shared
cursor pager is part of the host build. Rules 0.4.17 remains compatible
during the upgrade.
Deploy core 0.4.84 with CDK 0.4.11 before upgrading the
[sorting and search components](deployment-jenkins.md#controller-source-and-private-env).
The earlier packages continue to work while the host rolls out.
Use the 0.4.87 deployment manifest for Approval 0.2.16 and Stats 0.6.12.
It checks the new Approval minimum and installs the Stats sizing helper.

For core 0.4.69 and later, verify [migrations 066–070](migrations.md#core-0466),
[project links for approval previews](migrations.md#core-0468),
[history, folder and policy records](migrations.md#core-0469) and
the matching component versions. Build with the pinned shared UI library.
The static `/contextshare-chatgpt.user.js` route uses the sources under
`adapters/chatgpt/userscript/`. Keep that directory in the build context.
The assembler normalizes line endings to LF and inserts the message helpers
into the main script. Jenkins checks that the download begins with the
Tampermonkey metadata and matches the assembled source byte for byte.
The distributed script is bound to `pcp.trance-0.com`.
Review its destination and Settings instructions before using another host.
Approval uploads live in PostgreSQL and need no extra writable directory.

## Troubleshooting

- **Setup status unavailable.** Check that the deployment can reach the
  database and create or update its schema. A configured `PCP_ADMIN_TOKEN`
  must contain at least 32 characters. Correct the environment and redeploy.
- **Provider sign-in unavailable.** Check all six OIDC variables, matching
  callback origin, installed migrations and instance secret. A personal
  recovery token needs a readable local configuration even while the
  remote provider is unavailable.
- **Group required.** Check the verified ID token's `groups` claim for an
  exact match with the active required group. Administrators need both
  groups.
- **No generated token in the logs.** A configured environment token or
  Settings-managed token suppresses generation. If initialization was
  skipped, check that the build received the intended `DATABASE_URL`.

## Alternative local Jenkins target

[Jenkins deployment](deployment-jenkins.md) runs the same app with local
PostgreSQL and a GitHub-main webhook pipeline. Neon is used only as a
read-only snapshot source during migration; its runtime URLs are not copied
into the local Jenkins environment.

Session search uses the private Compose services described in [Docker deployment](deployment-docker-compose.md). A Vercel-only installation with no reachable search backend cannot serve session search; project tags and task names remain searchable in PostgreSQL.

## Codex plugin releases

First verify the candidate on Jenkins. Plugin tags `pcp-codex-v*` at that
commit trigger `.github/workflows/plugin-release.yml` to check Windows
compatibility and publish the Linux package through GitHub Releases. Compare
the published archive digest to the archived Jenkins checksum before
installing or advertising the new version. Jenkins deploys the server from
`main`. See the [release procedure](releases/codex-0.4.0.md).

## Notification worker

Run `node scripts/notification-worker.js` on an always-on host for event
notifications and heartbeat expiry. Set `PCP_NOTIFICATION_APP_URL` to the
PCP HTTPS origin and use the same `PCP_INSTANCE_SECRET` as the app. Docker
Compose starts the worker alongside PCP. Keep the instance secret stable to
preserve access to saved Bark keys and SMTP credentials.

For additional trusted SMTP relays, set `PCP_SMTP_ALLOWED_HOSTS` to a
comma-separated list of exact public DNS hostnames on the app. Allow outbound
TLS on 465 or STARTTLS on 587 as needed. Verify the account email in
**Settings → Notifications**. An upgrade preserves all existing choices.
Run the provided start script to check for a newer PCP version. Preflight
and build invocations of deploy-init do not send upgrade events.

## Jenkins delivery on the Linux worker

Each of the five component jobs verifies its npm package offline, archives it
and publishes by full Git revision under the private worker directory
`/var/lib/jenkins/pcp-packages`. Keep the directory on the same mounted host
path for every worker with the local-docker label. The core Jenkinsfile
subscribes to successful component builds. A failed publication cannot promote
a newer branch. Rebuild the missing component job to recover its package.

The default developer, Vercel and Docker builds are standalone. They run with
PostgreSQL and include Messaging, page find and local keyword search. The
optional pages, API handlers and workers are absent. Their URLs return 404.
Jenkins checks the compiled routes and the runtime image, then builds a
separate published image with all five components. It records each package
revision and digest in `/app/components.json`.

For every component trigger, Jenkins runs type checks, all application and
database tests, suite inventory verification, isolated restore and browser
workflows. A new core revision also runs standalone, adapter, documentation
and release guard checks. Every deployment rechecks all six upstream heads before
backup and again before rollout. A tip with the PCP-Test-Only trailer always
suppresses production changes, including downstream builds.
