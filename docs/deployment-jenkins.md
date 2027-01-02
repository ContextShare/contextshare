# Local Jenkins deployment

Jenkins deploys GitHub `ContextShare/contextshare` **main**, using
**Pipeline script from SCM**, script path `Jenkinsfile`, and the GitHub push
webhook. Runtime is the local Next.js app plus local PostgreSQL; Neon is the
read-only migration source, not the deployed runtime database.

## Controller, source and private env

Core 0.4.107 adds migration 076 for web plugin pairing. In the disposable
job, verify the credential digest, owner confirmation, one-time claim,
browser disconnect and the upgrade from an existing import token. The
runtime check requires the migration receipt and the sign-out cascade.
At the public edge, forward the trusted HTTPS scheme to the application.
The deployed web plugin endpoint should require sign-in on HTTPS.

The five component jobs `contextapproval`, `contextartifacts`, `contextrules`,
`contextsearch` and `contextstats` build the corresponding GitHub `main`
branches independently on spark-e004. Each webhook runs the repository's
Jenkinsfile, checks its exports and tests in an isolated Node container and
archives a package, source revision and SHA-256 manifest. Component jobs do
not deploy the application or require production credentials.

Successful package publication triggers the application job. Jenkins reads
the current five GitHub heads, verifies each publication and records the
selected revisions and SHA-256 digests. The downstream job runs all application
and database tests, verifies suite coverage, rebuilds the CLI fixture and
checks restore and browser integration. On a previously verified core it
can reuse the standalone, documentation, adapter and deployment guard results.
Before rollout both the core and all five
package heads must still match. A test-only tip prevents deployment. See
[the build modes](deployment-vercel-neon.md#jenkins-delivery-on-the-linux-worker).
Messaging stays in core.

If two component jobs overlap, GitHub can expose a new head before its
package is ready. During initial staging Jenkins pins each head once and
polls for its exact commit directory once per second for up to 30 seconds.
The five checks run in parallel. The CDK publisher checks the archive and
metadata in a temporary sibling directory, then renames it atomically.
An unavailable component registry, incomplete directory, invalid source or
checksum mismatch stops staging immediately. A timeout also stops staging.
Jenkins never substitutes an older package. Both release checks before
backup and deployment resolve the heads again and verify them without waiting.

Core 0.4.80 pins ContextShare CDK 0.4.9. Deploy that host before publishing
Approval 0.2.12, Artifacts 0.3.10, Rules 0.4.16, Search 0.2.3 and Stats 0.6.8.
The packages use shared account checks. Stats and Artifacts also share
page visibility and sign-in handling. Stats 0.6.9 requires core 0.4.81.
Approval 0.2.13 and Rules 0.4.17 require core 0.4.82. Deploy core 0.4.83
with CDK 0.4.10 before Rules 0.4.18 uses the shared cursor pager.
Jenkins checks each package's exact minimum, including earlier versions
during the transition. The restored
database must include migrations 066 through 074 for Markdown rules,
owner-defined task parents, browser imports, branch labels, private
HTML previews, project links, source history, folder grouping and approval policies.
Verify the migration records, SMTP settings and notification
triggers before switching traffic. Check that old rule snapshots survive
replay and that preview files remain visible only to their owner.

Deploy core 0.4.84 with CDK 0.4.11 before publishing Rules 0.4.19,
Stats 0.6.11 and Artifacts 0.3.12. These packages share table sorting.
Search 0.2.5 uses the same host for account-bound reads. Approval
0.2.15 keeps the 0.4.82 minimum for shared account checks.

Approval 0.2.16 uses the page identity watcher introduced in core 0.4.86.
Use the 0.4.87 deployment manifest with Stats 0.6.12. It includes the
shared chart sizing helper. When a package changes its host minimum
or file list, review both the host contract and the allowed paths before
publishing. Keep the previous verified bundle for rollback.

Deploy core 0.4.98 first. It adds migration 075 and pins CDK 0.4.12.
Rules 0.4.21 and Stats 0.6.13 require this host. The previous packages
remain usable during the rollout. Confirm the component versions and
source commits from the downstream build.

Deploy core 0.4.102 before Rules 0.4.23. It supplies the shared project
fixture used by the packaged database suites. The host accepts Rules
0.4.21 and 0.4.22 during the transition. With 0.4.23 the downstream
browser check follows the copy receipt directly into project drafts,
reloads the page and exercises browser navigation.

Deploy core 0.4.105 with CDK 0.4.13 before Rules 0.4.24. The host still
accepts Rules 0.4.23 with its original minimum. The shared pager gives
history, projects and task sessions 44-pixel controls on narrow screens.
Check both ends of the history list at 320 pixels.

The standalone, database and browser suites source
`deploy/jenkins/test_fixture.sh`. Each suite owns its cleanup trap.
The database suite allows 30 readiness attempts and the browser suites
allow 45. Each private network is checked before the database starts.
Keep the backup fixture's project and service labels on the temporary
database so the restore check can locate it.

Run the browser checks with the packaged Codex adapter. Exercise the
first hook and title command for a child without an existing registration.
Check that a child waiting for its parent creates no root task.
Verify the child’s task, conditions, selected action, outcome and recovery
after disabling delivery. This check runs in a disposable Linux environment.
The installer check runs offline after verifying both prior archive
checksums. Separate profiles exercise upgrades from 0.4.12 and 0.4.31,
a fresh install and a reinstall. The second upgrade uses a profile
path with spaces and an apostrophe. It leaves live enrollment alone.
Verify the plugin tag, Windows job and archive checksum before advertising the
update to enrolled devices. Browser import remains off until its owner
installs the userscript and configures a scoped token.

The standalone Jenkins stage runs the pinned library tests in a disposable
container, with the source mounted read-only. A clean checkout builds standalone by default. Initialize the pinned `lib`
submodule first. Jenkins checks the plain image for missing feature routes,
workers and compiled UI code. It also exercises the standalone permission
checks, restored data and keyword search on disposable PostgreSQL.
For the full build, `deploy/component-files.json` lists the only allowed
destinations. Jenkins verifies each host package against that list, including
its integration tests. The builder checks each digest again before adding
files. It rejects existing destinations. The report check requires the
combined set of core and component test suites.

With `deploy/compose.components.yml` the Compose switches `PCP_APPROVAL_ENABLED`, `PCP_ARTIFACTS_ENABLED`,
`PCP_RULES_ENABLED`, `PCP_SEARCH_ENABLED` and `PCP_STATS_ENABLED` default
to `true`. Set a switch to `false` to override account preferences across
the deployment. [Component settings](components/index.md) describes each
control. Existing bind-mount paths and backup procedures are unchanged.

### Main job

Jenkins builds the documentation once with strict Sphinx checks. A
successful full build archives `reports/docs/site.tar.gz` and
`reports/docs/SHA256SUMS`. The static site includes `.nojekyll`, the
release in `VERSION` and the source revision in `SOURCE_COMMIT`. For a
Pages update, use the contents of that verified archive at the root of
`gh-pages`. The manual Pages workflow only transfers those files to the
host. The build leaves superseded account planning notes out of the
public roadmap and its source download. The tracked file stays intact.
Pushing documentation to `main` runs no second Sphinx build.

Run PostgreSQL suites on the disposable server with at most two Vitest
workers, matching the container CPU limit. Setup and teardown hooks have
30 seconds for the restored schemas. The normal test timeout and the
report check requiring every suite and zero skips still apply.

For the two-device Approval check, delay just the original desktop answer
in Chromium while the phone asks for clarification and the waiter sends a
new revision. Let all inbox reads through. Require the server to reject the
old choice, the automatic read to return revision two and the board to show
the new options with none selected.

- Controller: http://127.0.0.1:8081/; job: `personal-context-protocol`.
- Repository: `https://github.com/ContextShare/contextshare.git`.
- Branch: `*/main`; script path: `Jenkinsfile`; lightweight checkout disabled.
- The `local-docker` label selects the remote Linux worker.
  The worker and host share the same absolute paths below
  `/home/motuariki/Documents/DockerVolumes`. Use the remote job from
  Windows. It requires no local Docker, package installation or image build.
- Webhook receiver: `https://jenkins.trance-0.com/github-webhook/`.
- Private agent env: `/var/lib/jenkins/secrets/pcp-deploy.env` inside
  `jenkins-local-docker`.

Push directly to `ContextShare/contextshare` on `main`. Its GitHub
webhook triggers the local Jenkins deployment; no fork sync or Vercel build is
required. Jenkins checks out the remote revision, not a local workspace.

When changing the repository on an existing job, run **Build Now** once after
saving the new SCM URL. The GitHub webhook can reach Jenkins while Git polling
still consults the previous build's checkout. Check that the bootstrap build
reads `Jenkinsfile` from the new URL. On the next push, verify the build cause
is **GitHub push** and its checked-out SHA matches the pushed `main` commit.
For a release, verify `/api/v1/health` reports that SHA with target `jenkins`.
For a test-only commit, verify the deployment stages were skipped and the
running SHA did not change. Keep the job name, Compose project, image prefix,
private environment and volume identities stable across repository transfers.
Each [component repository](components/index.md) gets its own build when it
ships code. Only the core job can deploy the integrated image after the release gates pass.

Keep runtime settings in the existing private, mode-0600 agent env file.
Changing the SCM remote does not require replacing this file or migrating the
database. Never copy Neon credentials into the runtime env.

Required local values: `DATABASE_URL` targeting `db:5432/pcp`,
`POSTGRES_PASSWORD` matching the existing cluster, `PCP_INSTANCE_SECRET`, and
`PCP_APP_URL`. Leave `PCP_ADMIN_TOKEN` empty to preserve the imported
Settings-managed admin credential. Setting it would replace that credential
on each startup. No Neon secret is sent to Docker builds or used at runtime.

`deploy/jenkins/prepare_env.py` copies the private source into the workspace,
validates local DB routing and required keys, and stamps version/image/commit
metadata. Jenkins deletes the workspace env in final cleanup.

## Build and deployment gates

For a build-only webhook run, add the Git trailer `PCP-Test-Only: true` to the
tip commit. Jenkins builds the images and runs the test gates. It skips the
production environment file, live backup, deployment and channel-plugin sync
for that revision (including rebuilds). It removes only its own temporary
image tags after checking their revision labels. It leaves release images intact.

1. Fetch GitHub main and record its commit.
2. Build the builder target with `npm run build`, then run TypeScript checks
   and all Vitest suites in bounded containers.
3. Build the production image without runtime credentials in its context.
   The runtime stage copies `drizzle/*.sql` and checks that the migration
   files referenced by `scripts/deploy-init.js` are present before deployment.
4. On releases, verify the clean checkout still matches GitHub main.
   Back up the live database, media and adapter configuration and verify
   a complete isolated restore before any container recreation.
5. Verify the tested commit is still current after the restore. A changed
   checkout, newer push or unavailable remote stops this deployment.
   Check storage (`deploy/jenkins/check_storage.sh`), then deploy PostgreSQL
   and the app with the existing Compose project and the bind-mounted data
   directory. Require health and database checks before success.

Images are tagged `personal-context-protocol:v0.1.25-jenkins.<BUILD_NUMBER>`;
software version is read from VERSION. Containers include that version, such
as `personal-context-protocol-app-v0.1.25`. PostgreSQL keeps its upstream
`16-alpine` image. The stable project remains `personal-context-protocol`. Version changes never
create a new data directory. OCI labels and `/api/v1/health` expose build
identity.

### Notification worker readiness

On spark-e004 the release job waits for both `app` and
`notification-worker` before starting the search indexer. The worker polls
the internal app service with a derived credential. Its first valid response,
including an empty queue, makes the worker ready. A failed request clears
readiness immediately. A missing response expires after 50 seconds from
the last successful poll. This allows a 10-second idle interval and a
30-second batch with 10 seconds of scheduling margin.

Compose probes the worker every 10 seconds and allows 45 seconds for startup.
Three consecutive failed checks after the startup grace period mark the
worker unhealthy. The probe reads only the worker's in-memory status on
its own loopback interface. It sends no provider requests, claims no jobs
and requires no credentials. A restart always requires a new successful poll.
See [Compose health checks](deployment-docker-compose.md#health-check)
for the read-only diagnostic command.

Jenkins verifies the running application's exact version and Git commit
separately from the database. The database check requires an initialized
`app_instance` at the same version and a valid `notification_runtime`
version at least as recent. A build or preflight alone cannot initialize a
fresh startup marker. A rollback may keep a higher marker. Preserve that
value to prevent repeating upgrade alerts on the next rollout. The check
never changes the marker or sends a notification.

## Tests, broker and plugin sync (v0.3.0)

The unit container receives the session-import planner read-only from the
checked-out commit. Jenkins runs `tests/*-db.test.ts` separately on a
throwaway PostgreSQL database and checks the two JUnit reports together.
Every Vitest suite must run exactly once without skips. The worker also
runs the Python protocol and adapter tests, builds the Codex archive twice
under different directory permissions and compares checksums. The installer
checks the revision and file hashes. Jenkins then uses the native Codex CLI
with temporary profiles and networking off to verify a fresh install and
an upgrade from the published 0.4.12 archive. A separate container downloads
the pinned CLI and prior archive without access to those profiles. Neither
container can change the worker's installed plugins.
The browser tests unpack that verified archive into a fresh client directory.
Successful builds retain the candidate `pcp-codex-v*.tar.gz` and `SHA256SUMS`
as Jenkins artifacts. Download both into one directory and run
`sha256sum --check SHA256SUMS` before extracting the candidate. Compare the
`source_sha` in `release.json` with the Jenkins checkout. When publishing,
tag that verified commit. The Linux release job normalizes file permissions,
timestamps and archive ordering. Compare the published checksum to the
Jenkins artifact before updating the server's advertised version.

## Release backups and restore checks

Keep `/home/motuariki/Documents/DockerVolumes/backups/personal-context-protocol`
on the host, owned by the Jenkins writer with mode 0700. The worker checks
the parent host bind before writing. Existing backups in the older agent
directory remain available. The live app and database do not mount the
backup directory.

Each release bundle contains `database.dump`, `postgres.image`, `blobs.tar`,
`adapters.tar` and `SHA256SUMS`. Starting with the first backup of a
migrated application it also includes `task-assets.tar`. Keep private bundles
outside Git and job artifacts. The worker publishes a unique directory
after validating the checksums, reading the file archives and restoring the
database in a network-disabled PostgreSQL 16 container with temporary memory
storage. It checks application metadata and discards the temporary cluster.
The drill compares the size and SHA-256 of each immutable task object with
its archive path. For every current file in PostgreSQL it checks that the
bytes exist in the correct owner and task namespace. It streams hashes and
sizes directly to the checker. No task names, filenames or contents enter
the log and no file archive is extracted on the host. A pre-050 bundle is
accepted only when neither the table nor the migration marker exists.
The manual database-only migration command checks only its database dump.
No existing data directory, database or Docker volume is used as a restore target.

To repeat the drill on a trusted release bundle from the worker checkout,
run `bash deploy/jenkins/verify_backup.sh /absolute/path/to/bundle`. The
original PostgreSQL image must be present on the worker. A failed check
blocks the release. Investigate the archive, image availability and database
size before retrying. Keep existing bundles until an operator approves removal.

`deploy.sh` starts the loopback broker (`--profile broker`) when
`PCP_BROKER_SECRETS_DIR` exists (see [broker.md](broker.md)). Then
`deploy/plugins/sync_openclaw_pcp.sh` and `deploy/plugins/sync_astrbot_relay.sh`
compare the installed plugins with `adapters/`; only on a difference they
back up the installed copy under `PCP_PLUGIN_BACKUP_DIR` (default
`DockerVolumes/pcp/plugin-backups`), install, restart the gateway / AstrBot,
and require health, plugin load and (gateway) Telegram plus openclaw-weixin
running, else they restore the backup and fail the build.

## PostgreSQL storage

The cluster lives in the host directory `PCP_POSTGRES_DATA_DIR` (default
`/home/motuariki/Documents/DockerVolumes/pcp/postgres`, owner 70:70, mode
700), bind-mounted at `/var/lib/postgresql/data`. Containers can be
recreated or removed freely; the data stays on the host. Compose never creates
the directory.

`deploy/jenkins/check_storage.sh` runs before `compose up db` and refuses to
deploy when:

- the directory is missing or not an absolute path;
- the directory is empty while the legacy named volume
  (`PCP_LEGACY_POSTGRES_VOLUME`, default
  `personal-context-protocol_pcp-postgres-0-1-0`) still holds a cluster;
- the directory is empty and `PCP_POSTGRES_ALLOW_EMPTY_INIT=1` is not set
  (only for a brand-new install);
- the project's running database uses a different mount (copying while it
  runs would produce a stale copy).

Before starting services, Jenkins checks the settings Compose resolves from
the private file and worker environment. Both the app and search indexer
must use the local database at `db:5432/pcp`. The default port may be omitted.
Only the `sslmode` query parameter is accepted. A nonempty `PCP_ADMIN_TOKEN`
blocks deployment to preserve the stored credential.

The media and adapter directories must exist. Jenkins pins the resolved
paths and rejects a change to a running database, media, adapter, broker,
OpenSearch or model bind. The broker secrets directory remains optional.
Guard tests use synthetic settings, isolated binds and a disposable database.
They leave the legacy rollback copy untouched.

### Private task file storage

Before the first deployment, provision the empty directory
`/home/motuariki/Documents/DockerVolumes/pcp/task-assets` with mode 0700 and
ownership matching the Jenkins writer and app. With a custom media directory,
use a sibling named `task-assets`. Jenkins sets `PCP_TASK_ASSET_HOST_DIR`
from that location and checks the writable bind at `/app/task-assets`.
Compose never creates the directory. Keep it free of symlinks and separate
from every other service directory and the backup destination.

The first upgrade accepts an older app without this bind only if no asset
configuration or layer files exist, the database has neither the 050 marker
nor its table and the new host directory is empty. After startup the host
directory and app mount must identify the same writable directory. A missing
or switched mount blocks later releases. If storage is unavailable, preserve
the existing directory and inspect the mount before restarting. Never point
an existing deployment at a new empty directory.

For recovery, verify the release bundle first. Restore the matching database
and file archives into isolated directories with the original permissions.
Preserve the owner/task/hash layout in `task-assets.tar`. From migration 056
the restore check verifies all referenced document versions, including
the current pointer, against their saved sizes and hashes. Recover message
attachments separately from `blobs.tar`. Validate the restored application
and its file downloads in isolation before switching any live bind.

### Migrating from the named volume (done 2026-11-05)

1. `bash deploy/jenkins/backup_database.sh ~/.local/state/pcp-backups/<ts>`
   (logical dump) and record row counts.
2. Announce, then stop the app and the database (`docker stop`).
3. Tar the volume, then copy it preserving ownership:
   `docker run --rm -v <legacy>:/from:ro -v <dir>:/to postgres:16-alpine sh -c 'cp -a /from/. /to/ && chown 70:70 /to && chmod 700 /to'`.
4. Redeploy the same image with this repository's `deploy.sh` (the guard now
   passes) and compare row counts.

The legacy volume is kept untouched for rollback. To roll back: stop the
stack, check out the previous `docker-compose.yml` (named volume), and run
`deploy.sh` from that commit; or restore the logical dump into the bind
directory's cluster with `pg_restore`.

The dedicated Buildx worker is capped at 8 GiB/four CPUs with one parallel
build step. Type checks use 1 GiB/two CPUs; tests use 2 GiB/two CPUs with at
most two workers. Runtime app is capped at 1 GiB and PostgreSQL at 512 MiB.
The pipeline and network checks have timeouts. If a build fails or stays
silent for five minutes, inspect the retained log before retrying; do not
increase resource use without measuring available RAM.

## Job configuration and verification

To restore SCM configuration on the existing job:

```bash
read -r -s -p 'Jenkins admin password: ' JENKINS_PASSWORD
export JENKINS_PASSWORD
python3 deploy/jenkins/configure_job.py
unset JENKINS_PASSWORD
```

The helper keeps the job's enabled/disabled state and backs up its previous
XML under ignored `logs/`. Push authorized commits to `ContextShare/contextshare` main. Verify
that Jenkins reports **Started by GitHub push**, checks out that SHA, and
returns the same commit and software version at
http://localhost:3000/api/v1/health. The separate database check requires the
stored app version and admin credential to be present. Existing admin and
session tokens remain in the imported database.

## Neon import and rollback

Neon's unpooled endpoint is used for the consistent read-only dump. The source
runs PostgreSQL 17.11; the local cluster runs PostgreSQL 16. A PostgreSQL 18
client exported a transaction snapshot and restored its public schema into a
separate local staging database after omitting only the unsupported
`transaction_timeout` session default. All 11 table fingerprints matched
before switching: 495 rows, including 7 topics, 16 sessions, 258 messages and
33 session tokens. The user-managed admin credential was preserved exactly.

The import is now local `pcp`; previous local data is retained as
`pcp_local_before_20261103` in the same cluster. Fresh dumps, original source
archive, row fingerprints, restore SQL and job/env backups are private under
`~/.local/state/pcp-jenkins/<UTC timestamp>/`; `latest-run` points to that run.
The source Neon database was not changed or shut down. This is a snapshot,
not ongoing replication: quiesce source writes and perform a final refresh
before retiring the remote runtime. Public routing and client URLs are a
separate cutover step.

## Verified deployment, 2026-11-03

GitHub push `793c5cf` automatically started
[Jenkins build #2](http://127.0.0.1:8081/job/personal-context-protocol/2/), which
completed SUCCESS. Production build, TypeScript checks, all 167 Vitest tests,
database backup and runtime checks passed. The health response reported
software `0.1.25`, target `jenkins`, and the exact pushed commit. Both versioned
containers were healthy. Post-rollout fingerprints proved all 495 imported
rows retained; only app_instance.version changed to 0.1.25. Admin/session token
hashes remained identical and the previous database was retained for rollback.
Private evidence is under the `latest-run` directory described above. The
existing plaintext Settings-managed admin token is still needed for browser
login; it cannot be recovered from its stored hash and was not reset.

## 0.4.0 persistent media and adapter policy

Before deploying, create `DockerVolumes/pcp/blobs` and `DockerVolumes/pcp/adapters`
(mode 700). `adapters/execution-policy.json` is owned by dashboard uid 1000,
mode 600; initialize with `{"groups":[]}` until the execution agent is installed.
The app mounts blobs read/write and adapters read-only. Include both directories
in backups with the PostgreSQL dump. `PCP_BLOB_HOST_DIR` and
`PCP_ADAPTER_CONFIG_HOST_DIR` override the host paths. Compose refuses missing
bind paths. Optional nginx configuration is `deploy/nginx/pcp.conf`; it does
not enable public caching of private images.

## Approval pilot gates

Changes to the in-process Approval pilot travel through this repository's
Pipeline from SCM. Check the checkout line for the remote SHA and GitHub
push cause count. Use the test-only trailer for the pilot. This runs the
full app build with the Jenkins worker's existing bounds, the documentation
build with warnings as errors, fresh PostgreSQL tests, all adapter suites,
the Approval browser workflow and storage guard tests. Do not run a
second deployment job for the same writer.

The Approval stage uses private test networking, randomly generated fixture
identities and no published ports. It restores the pre-043 database from
a synthetic dump and verifies that the original session, task and Settings
credential survive two migration passes and startup. It runs the same
runtime verifier used by deployment, checks the image label and health
revision against Git, then exercises the waiter and two separately signed-in
Chromium contexts. A temporary grant must leave the active writer intact.
The phone session requests clarification and submits the revised choice.
The desktop session submits a stale choice and must see a conflict. A
second test withdraws a session during bulk confirmation. No choice may be
applied and the results must hide the withdrawn ID and title.
The same isolated app runs the legacy
session sync, connection enrollment, account isolation, mobile and desktop
checks. It also exercises the backup scripts using synthetic data and
temporary bind directories. No production database or backup is used.
The worker needs Git history through `629dc22`, the Playwright 1.58.2 image, npm
and access to the Python package index for the separate documentation stage.
Temporary containers, the private network and the test image tag are removed
on exit. The CI interaction uses a test device. Complete a live second-device
trial separately before claiming that a real coding thread resumed.

### Recovering a stopped stack

An existing PostgreSQL cluster with no running database or application
cannot prove a first-time attachment of an empty task directory. The deploy
guard stops before startup. Restore and verify the previously paired storage
and database together. For a pre-050 upgrade, first bring the old verified
stack back online. For a migrated cluster, check the stored asset hashes
against the restored directory and verify the existing application bind
before running a normal deployment.
