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
SCRATCH=$(mktemp -d "$ROOT/pcp-storage-XXXXXXXXXXXX")
ID=${SCRATCH##*/}
ID=${ID,,}
RUNNING=
FAIL=0

cleanup() {
  if [[ -n "$RUNNING" ]]; then docker rm -f "$RUNNING" >/dev/null 2>&1 || true; fi
  # The agent created every file. No root helper or recursive parent cleanup.
  rm -f -- "$SCRATCH/full/PG_VERSION" "$SCRATCH/legacy/PG_VERSION" "$SCRATCH/compose.env" "$SCRATCH/rejected.log"
  rmdir -- "$SCRATCH/empty" "$SCRATCH/full" "$SCRATCH/legacy" "$SCRATCH/blobs" "$SCRATCH/adapters" "$SCRATCH" 2>/dev/null || true
}
trap cleanup EXIT
BLOB_BIND="$SCRATCH/blobs"
ADAPTER_BIND="$SCRATCH/adapters"
mkdir -- "$SCRATCH/empty" "$SCRATCH/full" "$SCRATCH/legacy" "$BLOB_BIND" "$ADAPTER_BIND"
echo 16 > "$SCRATCH/full/PG_VERSION"

# Use a synthetic private file to catch any drift between Compose and the
# guard. Render configuration only. No services are started by Compose.
cat > "$SCRATCH/compose.env" <<ENV
PCP_IMAGE=pcp-storage-test:fixture
DATABASE_URL='postgresql://pcp:fixture-private@db:5432/pcp?sslmode=disable'
PCP_ADMIN_TOKEN=''
PCP_POSTGRES_DATA_DIR='$SCRATCH/full'
PCP_BROKER_SECRETS_DIR='$SCRATCH/optional'
PCP_BLOB_HOST_DIR='$BLOB_BIND'
PCP_ADAPTER_CONFIG_HOST_DIR='$ADAPTER_BIND'
ENV
render_fixture() {
  env -u PCP_POSTGRES_DATA_DIR -u PCP_BROKER_SECRETS_DIR -u PCP_BLOB_HOST_DIR \
    -u PCP_ADAPTER_CONFIG_HOST_DIR -u PCP_ADMIN_TOKEN -u DATABASE_URL COMPOSE_PROJECT_NAME="$ID" "$@" \
    timeout 30s docker compose --env-file "$SCRATCH/compose.env" -f docker-compose.yml \
    -f deploy/jenkins/compose.override.yml --profile broker config --format json 2>/dev/null
}
resolved=$(render_fixture | python3 deploy/jenkins/resolve_storage.py)
if [[ "$resolved" != "$(printf '%s\n%s/full\n%s/optional\n%s\n%s' "$ID" "$SCRATCH" "$SCRATCH" "$BLOB_BIND" "$ADAPTER_BIND")" ]]; then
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
[[ "$without_broker" == "$(printf '%s\n%s/full\n\n%s\n%s' "$ID" "$SCRATCH" "$BLOB_BIND" "$ADAPTER_BIND")" ]]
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
expect ok      "existing cluster is accepted" "$SCRATCH/full"
expect blocked "failed legacy lookup cannot permit initialization" "$SCRATCH/empty" 1 unavailable
expect blocked "vanished legacy volume cannot permit initialization" "$SCRATCH/empty" 1 vanished
expect blocked "unsupported legacy driver cannot permit initialization" "$SCRATCH/empty" 1 unsupported
expect ok      "verified empty legacy directory permits explicit initialization" "$SCRATCH/empty" 1 local

echo 16 > "$SCRATCH/legacy/PG_VERSION"
expect blocked "legacy cluster blocks empty deployment" "$SCRATCH/empty" 0 local
expect blocked "legacy cluster overrides initialization opt-in" "$SCRATCH/empty" 1 local
expect ok      "migrated bind is accepted with rollback data intact" "$SCRATCH/full" 0 local
[[ "$(cat "$SCRATCH/legacy/PG_VERSION")" == 16 ]]

RUNNING=$(docker run --rm -d --network none --label "com.docker.compose.project=$ID" \
  --label com.docker.compose.service=app --tmpfs /var/lib/postgresql/data \
  --mount "type=bind,source=$BLOB_BIND,target=/app/blobs" \
  --mount "type=bind,source=$ADAPTER_BIND,target=/run/pcp-adapters,readonly" \
  --entrypoint sleep "$IMAGE" 120)
expect ok "running app keeps both host binds" "$SCRATCH/full"
BLOB_BIND="$SCRATCH/empty" expect blocked "existing empty directory cannot replace live media" "$SCRATCH/full"
ADAPTER_BIND="$SCRATCH/empty" expect blocked "existing empty directory cannot replace the adapter policy" "$SCRATCH/full"
docker rm -f "$RUNNING" >/dev/null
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

if [[ -e "$SCRATCH/missing" ]]; then echo "FAIL - check created the missing directory"; FAIL=1; fi
exit "$FAIL"
