#!/usr/bin/env bash
# Exercise the production storage guard against real Docker binds. Only the
# legacy volume metadata is simulated. Jenkins maps this workspace onto the
# same path on the Docker host. Never mount the checkout or production data.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
umask 077
IMAGE=${PCP_STORAGE_PROBE_IMAGE:-postgres:16-alpine}
ROOT="$PWD/.tmp-storage-test"
[[ ! -L "$ROOT" ]]
mkdir -p -- "$ROOT"
python3 -B deploy/jenkins/test_task_asset_archive.py
SCRATCH=$(mktemp -d "$ROOT/pcp-storage-XXXXXXXXXXXX")
ID=${SCRATCH##*/}
ID=${ID,,}
RUNNING=
LEGACY_DB=
TRACKED_APP=
FAIL=0

cleanup() {
  if [[ -n "$RUNNING" ]]; then docker rm -f "$RUNNING" >/dev/null 2>&1 || true; fi
  if [[ -n "$LEGACY_DB" ]]; then docker rm -f "$LEGACY_DB" >/dev/null 2>&1 || true; fi
  if [[ -n "$TRACKED_APP" ]]; then docker rm -f "$TRACKED_APP" >/dev/null 2>&1 || true; fi
  # The agent created every file. No root helper or recursive parent cleanup.
  rm -f -- "$SCRATCH/full/PG_VERSION" "$SCRATCH/legacy/PG_VERSION" "$SCRATCH/compose.env" "$SCRATCH/rejected.log"
  if [[ -L "$SCRATCH/task-assets" ]]; then unlink "$SCRATCH/task-assets"; fi
  rm -f -- "$SCRATCH/task-assets/.prior" "$SCRATCH/prepared.env"
  rmdir -- "$SCRATCH/empty" "$SCRATCH/full" "$SCRATCH/legacy" "$SCRATCH/blobs" "$SCRATCH/adapters" \
    "$SCRATCH/task-assets" "$SCRATCH" 2>/dev/null || true
}
trap cleanup EXIT
BLOB_BIND="$SCRATCH/blobs"
ADAPTER_BIND="$SCRATCH/adapters"
ASSET_BIND="$SCRATCH/task-assets"
mkdir -- "$SCRATCH/empty" "$SCRATCH/full" "$SCRATCH/legacy" "$BLOB_BIND" "$ADAPTER_BIND" "$ASSET_BIND"
echo 16 > "$SCRATCH/full/PG_VERSION"

# Use a synthetic private file to catch any drift between Compose and the
# guard. Render configuration only. No services are started by Compose.
cat > "$SCRATCH/compose.env" <<ENV
PCP_IMAGE=pcp-storage-test:fixture
DATABASE_URL='postgresql://pcp:fixture-private@db:5432/pcp?sslmode=disable'
PCP_ADMIN_TOKEN=''
POSTGRES_PASSWORD=fixture-private
PCP_INSTANCE_SECRET=00000000000000000000000000000000
PCP_APP_URL=https://pcp.test
PCP_POSTGRES_DATA_DIR='$SCRATCH/full'
PCP_BROKER_SECRETS_DIR='$SCRATCH/optional'
PCP_BLOB_HOST_DIR='$BLOB_BIND'
PCP_ADAPTER_CONFIG_HOST_DIR='$ADAPTER_BIND'
PCP_SEARCH_DATA_DIR='$SCRATCH/index'
PCP_SEARCH_MODEL_DIR='$SCRATCH/models'
ENV
python3 deploy/jenkins/prepare_env.py "$SCRATCH/compose.env" "$SCRATCH/prepared.env" >/dev/null
grep -Fxq "PCP_TASK_ASSET_HOST_DIR=$ASSET_BIND" "$SCRATCH/prepared.env"
printf "PCP_TASK_ASSET_HOST_DIR='%s'\n" "$ASSET_BIND" >> "$SCRATCH/compose.env"
render_fixture() {
  env -u PCP_POSTGRES_DATA_DIR -u PCP_BROKER_SECRETS_DIR -u PCP_BLOB_HOST_DIR \
    -u PCP_TASK_ASSET_HOST_DIR -u PCP_SEARCH_DATA_DIR -u PCP_SEARCH_MODEL_DIR \
    -u PCP_ADAPTER_CONFIG_HOST_DIR -u PCP_ADMIN_TOKEN -u DATABASE_URL COMPOSE_PROJECT_NAME="$ID" "$@" \
    timeout 30s docker compose --env-file "$SCRATCH/compose.env" -f docker-compose.yml -f deploy/compose.components.yml \
    -f deploy/jenkins/compose.override.yml --profile broker config --format json 2>/dev/null
}
resolved=$(render_fixture | python3 deploy/jenkins/resolve_storage.py)
if [[ "$resolved" != "$(printf '%s\n' "$ID" "$SCRATCH/full" "$SCRATCH/optional" "$BLOB_BIND" "$ADAPTER_BIND" "$ASSET_BIND" "$SCRATCH/index" "$SCRATCH/models")" ]]; then
  echo "FAIL - storage resolver ignored the Compose project or private file binds" >&2
  exit 1
fi
echo "ok   - storage resolver returns only the project and configured bind paths"
without_broker=$(render_fixture DATABASE_URL=postgres://fixture-private@db/pcp | python3 -c '
import json, sys
config = json.load(sys.stdin)
config["services"].pop("broker", None)
json.dump(config, sys.stdout)
' | python3 deploy/jenkins/resolve_storage.py)
[[ "$without_broker" == "$(printf '%s\n' "$ID" "$SCRATCH/full" '' "$BLOB_BIND" "$ADAPTER_BIND" "$ASSET_BIND" "$SCRATCH/index" "$SCRATCH/models")" ]]
echo "ok   - optional broker and default database port may be omitted"

expect_rejection() {
  if python3 deploy/jenkins/resolve_storage.py >"$SCRATCH/rejected.log" 2>&1 ||
     ! grep -Fq "$1" "$SCRATCH/rejected.log" || grep -Eq 'fixture-private|postgres(ql)?://' "$SCRATCH/rejected.log"; then
    echo "FAIL - $2" >&2
    exit 1
  fi
  echo "ok   - $2"
}
render_fixture DATABASE_URL=postgresql://fixture-private@elsewhere/pcp |
  expect_rejection 'requires app' 'worker database redirect is refused without printing the URL'
render_fixture DATABASE_URL=postgresql://fixture-private@db:5432/other |
  expect_rejection 'requires app' 'a different database on the same server is refused'
render_fixture 'DATABASE_URL=postgresql://fixture-private@db:5432/pcp?host=elsewhere' |
  expect_rejection 'requires app' 'database routing override in the query is refused'
render_fixture PCP_ADMIN_TOKEN=fixture-private |
  expect_rejection 'stored admin credential' 'worker admin override is refused without printing the token'
render_fixture PCP_TASK_ASSET_HOST_DIR="$SCRATCH/other" |
  expect_rejection 'sibling' 'a task directory outside the expected sibling is refused'
render_fixture PCP_SEARCH_MODEL_DIR="$ASSET_BIND/nested" |
  expect_rejection 'overlap' 'a nested storage directory is refused'
render_fixture PCP_POSTGRES_DATA_DIR="$ASSET_BIND" |
  expect_rejection 'overlap' 'a task directory sharing database storage is refused'
render_fixture | python3 -c '
import json, sys
config = json.load(sys.stdin)
config["services"]["app"]["environment"]["PCP_TASK_ASSET_DIR"] = "/app/blobs"
json.dump(config, sys.stdout)
' | expect_rejection 'sibling' 'a mismatch between app configuration and mounted storage is refused'
render_fixture | python3 -c '
import json, sys
config = json.load(sys.stdin)
config["services"]["search-indexer"]["environment"]["DATABASE_URL"] = "postgres://fixture-private@db:5433/pcp"
json.dump(config, sys.stdout)
' | expect_rejection 'requires search-indexer' 'misrouted indexer is refused independently'

# Limit the shim to this guard subprocess. Probes, container discovery, mount
# inspection and permissions all use real Docker. A legacy probe can only
# receive this test's private bind path. Never query, create or remove volumes.
run_check() (
  export SCRATCH
  export PCP_POSTGRES_DATA_DIR="$1" PCP_POSTGRES_ALLOW_EMPTY_INIT="${2:-}"
  export PCP_BLOB_HOST_DIR="$BLOB_BIND" PCP_ADAPTER_CONFIG_HOST_DIR="$ADAPTER_BIND"
  export PCP_TASK_ASSET_HOST_DIR="$ASSET_BIND" PCP_SEARCH_DATA_DIR="$SCRATCH/index"
  export PCP_SEARCH_MODEL_DIR="$SCRATCH/models" PCP_BROKER_SECRETS_DIR="$SCRATCH/optional"
  export COMPOSE_PROJECT_NAME="$ID" PCP_LEGACY_POSTGRES_VOLUME="$ID-legacy"
  export FIXTURE="${3:-absent}"
  docker() {
    if [[ "$1" != volume ]]; then command docker "$@"; return; fi
    case "$2" in
      ls)
        [[ "$4" == "name=$PCP_LEGACY_POSTGRES_VOLUME" ]] || return 1
        [[ "$FIXTURE" != unavailable ]] || return 1
        if [[ "$FIXTURE" == absent ]]; then
          printf '%s-other\n' "$PCP_LEGACY_POSTGRES_VOLUME"
        else
          printf '%s\n' "$PCP_LEGACY_POSTGRES_VOLUME"
        fi
        ;;
      inspect)
        [[ "${!#}" == "$PCP_LEGACY_POSTGRES_VOLUME" ]] || return 1
        case "$FIXTURE" in
          local) printf '%s/legacy\n' "$SCRATCH" ;;
          unsupported) printf '\n' ;;
          *) return 1 ;;
        esac
        ;;
      *) return 1 ;;
    esac
  }
  export -f docker
  bash deploy/jenkins/check_storage.sh >/dev/null 2>&1
)
expect() { # expect <ok|blocked> <name> <dir> [allow] [legacy fixture]
  local want=$1 name=$2 got
  shift 2
  if run_check "$@"; then got=ok; else got=blocked; fi
  if [[ "$got" == "$want" ]]; then echo "ok   - $name"; else echo "FAIL - $name (wanted $want, got $got)"; FAIL=1; fi
}

expect blocked "missing bind dir is refused" "$SCRATCH/missing" 1
expect blocked "relative bind path is refused" "relative/path"
expect blocked "empty bind dir needs explicit opt-in" "$SCRATCH/empty"
expect ok      "empty bind accepted for a new install" "$SCRATCH/empty" 1
BLOB_BIND="$SCRATCH/missing" expect blocked "missing media directory is refused before startup" "$SCRATCH/full"
ADAPTER_BIND="$SCRATCH/missing" expect blocked "missing adapter directory is refused before startup" "$SCRATCH/full"
ASSET_BIND="$SCRATCH/empty" expect blocked "an unrelated directory cannot become private storage" "$SCRATCH/full"
rmdir -- "$ASSET_BIND"
expect blocked "the private directory must already exist" "$SCRATCH/full"
ln -s "$SCRATCH/empty" "$ASSET_BIND"
expect blocked "symlinked private directories are refused" "$SCRATCH/full"
unlink "$ASSET_BIND"
mkdir -m 755 "$ASSET_BIND"
expect blocked "a public private-file directory is refused" "$SCRATCH/full"
chmod 700 "$ASSET_BIND"
printf prior > "$ASSET_BIND/.prior"
expect blocked "the first bind may not hide existing files" "$SCRATCH/full"
rm -- "$ASSET_BIND/.prior"
expect blocked "offline cluster cannot prove an empty first task directory" "$SCRATCH/full"
expect blocked "failed legacy lookup cannot permit initialization" "$SCRATCH/empty" 1 unavailable
expect blocked "vanished legacy volume cannot permit initialization" "$SCRATCH/empty" 1 vanished
expect blocked "unsupported legacy driver cannot permit initialization" "$SCRATCH/empty" 1 unsupported
expect ok      "verified empty legacy directory permits explicit initialization" "$SCRATCH/empty" 1 local

echo 16 > "$SCRATCH/legacy/PG_VERSION"
expect blocked "legacy cluster blocks empty deployment" "$SCRATCH/empty" 0 local
expect blocked "legacy cluster overrides initialization opt-in" "$SCRATCH/empty" 1 local
expect blocked "offline cluster is refused even with legacy rollback data" "$SCRATCH/full" 0 local
[[ "$(cat "$SCRATCH/legacy/PG_VERSION")" == 16 ]]

RUNNING=$(docker run --rm -d --network none --label "com.docker.compose.project=$ID" \
  --label com.docker.compose.service=app --tmpfs /var/lib/postgresql/data \
  --mount "type=bind,source=$BLOB_BIND,target=/app/blobs" \
  --mount "type=bind,source=$ADAPTER_BIND,target=/run/pcp-adapters,readonly" \
  --entrypoint sleep "$IMAGE" 120)
# Exercise the one-time transition against an isolated database with a real
# migration table. It never shares a network, port or host mount.
LEGACY_DB=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=postgres -e POSTGRES_DB=pcp_test -e POSTGRES_PASSWORD=fixture-private "$IMAGE")
for _ in {1..45}; do
  if docker exec "$LEGACY_DB" pg_isready -q -h 127.0.0.1 -U postgres -d pcp_test; then break; fi
  sleep 1
done
schema() { docker exec "$LEGACY_DB" psql -XqAtw -v ON_ERROR_STOP=1 -U postgres -d pcp_test -c "$1"; }
schema 'CREATE TABLE schema_migrations(version text PRIMARY KEY)'
transition() (
  source deploy/jenkins/task_asset_guard.sh
  check_task_assets "$RUNNING" "$LEGACY_DB" "$BLOB_BIND" "$ASSET_BIND" "$ADAPTER_BIND"
  [[ $ASSET_MODE == legacy ]]
)
transition
(
  source deploy/jenkins/task_asset_guard.sh
  check_task_assets '' "$LEGACY_DB" "$BLOB_BIND" "$ASSET_BIND" "$ADAPTER_BIND"
  [[ $ASSET_MODE == initial ]]
)
printf prior > "$ASSET_BIND/.prior"
if transition 2>/dev/null; then echo 'FAIL - first bind was not empty'; exit 1; fi
rm -- "$ASSET_BIND/.prior"
schema "INSERT INTO schema_migrations VALUES ('050_task_assets')"
if transition 2>/dev/null; then echo 'FAIL - a migrated DB cannot omit its bind'; exit 1; fi
schema 'TRUNCATE schema_migrations; CREATE TABLE task_assets(id uuid)'
if transition 2>/dev/null; then echo 'FAIL - partial task migration was accepted'; exit 1; fi
echo 'ok   - only a genuine pre-050 DB and empty initial bind are accepted'
docker rm -f "$LEGACY_DB" >/dev/null
LEGACY_DB=
docker rm -f "$RUNNING" >/dev/null
RUNNING=

start_app() {
  RUNNING=$(docker run --rm -d --network none --label "com.docker.compose.project=$ID" \
    --label com.docker.compose.service=app --tmpfs /var/lib/postgresql/data \
    --mount "type=bind,source=$BLOB_BIND,target=/app/blobs" \
    --mount "type=bind,source=$ADAPTER_BIND,target=/run/pcp-adapters,readonly" \
    -e PCP_TASK_ASSET_DIR=/app/task-assets -e PCP_TASK_ASSET_HOST_DIR="$ASSET_BIND" \
    "$@" --entrypoint sleep "$IMAGE" 120)
}
start_app
expect blocked "configured app with no private bind is refused" "$SCRATCH/full"
docker rm -f "$RUNNING" >/dev/null
start_app --mount "type=bind,source=$SCRATCH/empty,target=/app/task-assets"
expect blocked "switched private directory is refused" "$SCRATCH/full"
docker rm -f "$RUNNING" >/dev/null
start_app --mount "type=bind,source=$ASSET_BIND,target=/app/task-assets,readonly"
expect blocked "read-only private directory is refused" "$SCRATCH/full"
docker rm -f "$RUNNING" >/dev/null
start_app --mount "type=bind,source=$ASSET_BIND,target=/app/task-assets"
printf prior > "$ASSET_BIND/.prior"
expect ok "running app keeps all three host binds and its files" "$SCRATCH/full"
expect ok "verified app bind is accepted with rollback data intact" "$SCRATCH/full" 0 local
[[ "$(cat "$SCRATCH/legacy/PG_VERSION")" == 16 ]]
rm -- "$ASSET_BIND/.prior"
BLOB_BIND="$SCRATCH/empty" expect blocked "existing empty directory cannot replace live media" "$SCRATCH/full"
ADAPTER_BIND="$SCRATCH/empty" expect blocked "existing empty directory cannot replace the adapter policy" "$SCRATCH/full"
TRACKED_APP=$RUNNING
RUNNING=

start_db() {
  RUNNING=$(docker run --rm -d --network none --label "com.docker.compose.project=$ID" \
    --label com.docker.compose.service=db --mount "type=bind,source=$1,target=/var/lib/postgresql/data,readonly" \
    --entrypoint sleep "$IMAGE" 120)
}
start_db "$SCRATCH/legacy"
expect blocked "running db on a different mount blocks a stale copy" "$SCRATCH/full"
docker rm -f "$RUNNING" >/dev/null
RUNNING=
start_db "$SCRATCH/full"
expect ok "running db on the configured bind supports a normal redeploy" "$SCRATCH/full"
docker rm -f "$TRACKED_APP" >/dev/null
TRACKED_APP=
expect blocked "an unverified running database cannot start a first private bind" "$SCRATCH/full"

if [[ -e "$SCRATCH/missing" ]]; then echo "FAIL - check created the missing directory"; FAIL=1; fi
exit "$FAIL"
