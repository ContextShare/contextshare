# Deployment: Docker Compose

Docker Compose runs the Next.js app and a local Postgres database. The app image is tagged with the project version from the root `VERSION` file.

## Requirements

- Docker Engine with Compose v2
- Node.js only if you want to run local checks outside Docker

## Versioned Image Tag

Before building, export the version from the root file:

PowerShell:

```powershell
$env:PCP_VERSION = (Get-Content VERSION).Trim()
```

Bash:

```bash
export PCP_VERSION="$(cat VERSION)"
```

Initialize the shared UI library with `git submodule update --init --checkout -- lib`.
Use `PCP_VERSION` to give each release a distinct image tag. By default Compose
starts the core application, PostgreSQL and the notification worker. It needs
no component publication, search service or private task file mount.

## Start Locally

PostgreSQL data lives in a host directory (bind mount), not in a Docker named
volume, so recreating or removing containers never loses it. Create the
directory once, owned by the image's `postgres` user (uid 70), and point
`PCP_POSTGRES_DATA_DIR` at it if you do not use the default path:

```bash
export PCP_POSTGRES_DATA_DIR="$HOME/pcp-data/postgres"
export PCP_BLOB_HOST_DIR="$HOME/pcp-data/blobs"
export PCP_TASK_ASSET_HOST_DIR="$HOME/pcp-data/task-assets"
export PCP_ADAPTER_CONFIG_HOST_DIR="$HOME/pcp-data/adapters"
mkdir -m 700 -p "$PCP_BLOB_HOST_DIR" "$PCP_TASK_ASSET_HOST_DIR" "$PCP_ADAPTER_CONFIG_HOST_DIR"
mkdir -p "$PCP_POSTGRES_DATA_DIR"
docker run --rm -v "$PCP_POSTGRES_DATA_DIR:/d" --entrypoint sh postgres:16-alpine -c 'chown 70:70 /d && chmod 700 /d'
npm run docker:up
```

Compose never creates the directory (`create_host_path: false`); a missing
directory fails the start instead of silently creating an empty database.

`npm run docker:up` creates or repairs `.env` with random local credentials, builds the app, starts Postgres, initializes the database after Postgres is healthy, and prints the generated first-login token once in app container logs when `PCP_ADMIN_TOKEN` is empty. Log in with that token, then change it immediately in **Settings**.

## Environment Variables

Compose provides local defaults for development. Override them when needed:

| Name | Default | Purpose |
|---|---|---|
| `PCP_VERSION` | `0.3.1` | App image tag and Docker build version |
| `PCP_POSTGRES_DATA_DIR` | `/home/motuariki/Documents/DockerVolumes/pcp/postgres` | Host directory bind-mounted as the PostgreSQL data directory (must exist, owner 70:70) |
| `PCP_TASK_ASSET_HOST_DIR` | `/home/motuariki/Documents/DockerVolumes/pcp/task-assets` | Private, writable 0700 sibling of the media bind mounted at `/app/task-assets`. See [private task file storage](deployment-jenkins.md#private-task-file-storage). |
| `PCP_PORT` | `127.0.0.1:3000` | Host address:port mapped to the app container (loopback by default; publish through a TLS reverse proxy) |
| `PCP_APP_URL` | `http://localhost:3000` | Public app URL used by clients |
| `PCP_INSTANCE_SECRET` | Local placeholder | 32+ character instance secret |
| `POSTGRES_PASSWORD` | Generated in `.env` | Local Postgres password |
| `DATABASE_URL` | Generated in `.env` | App connection string for the Compose Postgres service |
| `PCP_ADMIN_TOKEN` | Empty | Optional 32+ character break-glass admin token |
| `PCP_OIDC_*` | Empty | Casdoor sign-in; see [auth-oidc.md](auth-oidc.md). Sign-in is disabled until all six are set. |
| `PCP_BREAK_GLASS_ADMIN_LOGIN` | Empty | `1` re-enables admin-token login (emergency only) |

## Reset Admin Token With Env

If the database is already initialized and the admin token is lost:

1. Set `PCP_ADMIN_TOKEN` to a new 32+ character value.
2. Recreate the app container:

```bash
docker compose up -d --build app
```

3. Log in with `PCP_ADMIN_TOKEN`.
4. To move the credential back into database-managed settings, unset `PCP_ADMIN_TOKEN`, recreate the app container, then open **Settings** and set a custom admin token.

Build and runtime logs report whether `PCP_ADMIN_TOKEN` is configured. User-supplied `PCP_ADMIN_TOKEN` values are not printed. If deploy initialization generates a first-login token because `PCP_ADMIN_TOKEN` is empty, that generated token is printed once so the local deployment can log in without pre-seeded credentials.

## Health Check

```bash
curl http://localhost:3000/api/v1/health
```

Expected response:

```json
{
  "status": "ok",
  "version": "0.3.1",
  "database": "pending"
}
```

The app health endpoint reports the running release. To check notification
dispatch separately, run these commands against the active Compose project.

```bash
docker compose ps notification-worker
docker compose exec -T notification-worker node scripts/notification-worker.js --healthcheck
```

Exit status zero means the worker received a valid dispatch response within
50 seconds and has seen no subsequent failure. The probe uses a private
loopback endpoint with no published port and never triggers delivery.
If it fails, check app health, the internal service name `app` and the shared
`PCP_INSTANCE_SECRET` configuration without printing or rotating the secret.
Check **Settings → Notifications** for the outcome of individual attempts.
An empty queue also counts as a healthy poll.

## Stop

```bash
docker compose down
```

`docker compose down` (with or without `-v`) leaves the data directory in
place. Delete `PCP_POSTGRES_DATA_DIR` yourself only if you really want to
discard the database.

For remote-SCM builds and automatic local deployments, use the
[Jenkins target](deployment-jenkins.md). Its stable bind-mounted data directory
preserves data while image tags include both software version and Jenkins build.

### Private session search

For a verified full build, [Jenkins](deployment-jenkins.md) stages the five
packages and adds `-f deploy/compose.components.yml` after `-f docker-compose.yml`.
The override enables the published build and mounts private task files.
Before starting these services, create the two bind directories selected by
`PCP_SEARCH_DATA_DIR` and `PCP_SEARCH_MODEL_DIR` (defaults next to the PCP blob
store). Give the former to OpenSearch uid 1000 and restrict both to mode 0700.
OpenSearch requires host `vm.max_map_count` of at least 262144. For NVIDIA hosts
append `-f deploy/search-gpu.compose.yml` after `-f deploy/compose.components.yml` (Jenkins:
set `PCP_SEARCH_GPU=1` in the deploy shell). CPU inference is supported but slower.
Neither service publishes a port. Do not attach untrusted containers to the search
or model-download networks. Only model download needs outbound internet.

`search-indexer` reconciles JSON documents by session ID from PostgreSQL about
once a minute, including edits and deletions. It indexes title, context and
ordered messages, not credential tables, attachments or raw import metadata.
It embeds overlapping passages locally with the pinned EmbeddingGemma 2 270M
model. Lexical search is available during vector backfill or model downtime.
Check indexing with `docker compose logs --tail 30 search-indexer` and
`docker compose exec opensearch curl -fsS 'localhost:9200/pcp-sessions-gemma2-v1/_count?q=ready:true'`.
A missing index is rebuilt on worker startup. Model or mapping upgrades require a
new index name and backfill; never mix two model revisions in the same index.

To verify document identity, completed vector coverage, and positive/negative
semantic scope checks: `docker compose exec search-indexer node search/verify.js`.
