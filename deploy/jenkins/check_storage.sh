#!/usr/bin/env bash
# Refuse to start PostgreSQL on an empty data directory by accident.
#
# PCP keeps its PostgreSQL cluster in a host bind mount
# (PCP_POSTGRES_DATA_DIR, default below). Older deployments used the Docker
# named volume PCP_LEGACY_POSTGRES_VOLUME. The postgres image initializes a
# brand-new, empty cluster whenever its data directory is empty, so a deploy
# that points at an empty or missing bind directory would silently "lose" the
# data that is still in the old volume. This check runs before `compose up db`:
#
#   bind dir has a cluster (PG_VERSION)            -> ok
#   bind dir missing                               -> refuse (compose must not create it)
#   bind dir empty, legacy volume has a cluster    -> refuse (migrate first)
#   bind dir empty, no legacy cluster              -> refuse unless
#                                                     PCP_POSTGRES_ALLOW_EMPTY_INIT=1
#   project db container running on another mount -> refuse (stop it, then copy,
#                                                     so the copy is not stale)
#
# Inspection runs in throwaway containers, so it works from the Jenkins agent
# and needs no host permissions on the uid-70 data directory.
set -Eeuo pipefail
source "$(dirname "$0")/task_asset_guard.sh"

DATA_DIR=${PCP_POSTGRES_DATA_DIR:-/home/motuariki/Documents/DockerVolumes/pcp/postgres}
BLOBS=${PCP_BLOB_HOST_DIR:-/home/motuariki/Documents/DockerVolumes/pcp/blobs}
ADAPTERS=${PCP_ADAPTER_CONFIG_HOST_DIR:-/home/motuariki/Documents/DockerVolumes/pcp/adapters}
ASSETS=${PCP_TASK_ASSET_HOST_DIR:-${BLOBS%/*}/task-assets}
INDEX=${PCP_SEARCH_DATA_DIR:-/home/motuariki/Documents/DockerVolumes/pcp/opensearch}
MODELS=${PCP_SEARCH_MODEL_DIR:-/home/motuariki/Documents/DockerVolumes/pcp/search-models}
BROKER=${PCP_BROKER_SECRETS_DIR-/home/motuariki/Documents/DockerVolumes/pcp/broker-secrets}
LEGACY_VOLUME=${PCP_LEGACY_POSTGRES_VOLUME:-personal-context-protocol_pcp-postgres-0-1-0}
PROJECT=${COMPOSE_PROJECT_NAME:-personal-context-protocol}
PROBE_IMAGE=${PCP_STORAGE_PROBE_IMAGE:-postgres:16-alpine}

block() {
  echo "Deployment blocked: PCP.Jenkins/storage — $1" >&2
  exit 1
}

[[ "$DATA_DIR" == /* ]] || block "PCP_POSTGRES_DATA_DIR must be an absolute host path"
[[ "$LEGACY_VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || block "invalid legacy volume name"

# Use the image's declared data path to avoid an anonymous Docker volume.
# --mount must fail for a missing source, never create a new host directory.
probe_bind() {
  local path=$1
  [[ "$path" == /* && "$path" != / && "$path" != *','* && "$path" != *'"'* && ! "$path" =~ [[:cntrl:]] ]] || return 1
  docker run --rm --network none --entrypoint sh \
    --mount "type=bind,source=$path,target=/var/lib/postgresql/data,readonly" "$PROBE_IMAGE" -ec '
      cd /var/lib/postgresql/data
      if [ -f PG_VERSION ] && [ -s PG_VERSION ]; then
        version=$(cat PG_VERSION)
        case "$version" in ""|*[!0-9]*) exit 1;; esac
        echo "cluster $(stat -c %u:%g .) $version"
      else
        entries=$(ls -A)
        [ -z "$entries" ] || exit 1
        echo empty
      fi' 2>/dev/null
}

# A named mount could silently create a new volume if the original vanished.
# Check only the mountpoint of an existing plain local rollback volume. Never
# treat a failed query, a remote driver or an unreadable directory as empty.
require_no_legacy_cluster() {
  local names name mountpoint state
  names=$(docker volume ls --filter "name=$LEGACY_VOLUME" --format '{{.Name}}') ||
    block "cannot determine whether a legacy database volume exists"
  while IFS= read -r name; do
    [[ "$name" == "$LEGACY_VOLUME" ]] || continue
    mountpoint=$(docker volume inspect --format '{{if and (eq .Driver "local") (not .Options)}}{{.Mountpoint}}{{end}}' "$name") ||
      block "cannot inspect the legacy database volume"
    state=$(probe_bind "$mountpoint") ||
      block "cannot verify the legacy database volume is empty"
    [[ "$state" == empty ]] ||
      block "the legacy volume still holds a cluster. Migrate it before starting an empty database"
  done <<<"$names"
}

# A different existing directory can pass a Compose bind check while hiding
# the files just backed up. A first installation has no app to compare with.
RUNNING_APP=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.service=app)
check_app_bind() {
  local target=$1 path=$2 current
  [[ $path == /* && -d $path ]] || block "$target requires an existing host directory"
  [[ -n $RUNNING_APP ]] || return 0
  current=$(docker inspect --format \
    "{{range .Mounts}}{{if and (eq .Destination \"$target\") (eq .Type \"bind\")}}{{.Source}}{{end}}{{end}}" "$RUNNING_APP") ||
    block "cannot inspect the running app bind for $target"
  [[ $current == "$path" ]] || block "the configured $target bind differs from the running app. Migrate the directory before switching"
}
[[ "$RUNNING_APP" != *$'\n'* ]] || block "more than one running project app"
check_app_bind /app/blobs "$BLOBS"
check_app_bind /run/pcp-adapters "$ADAPTERS"

# Prevent the new bind from introducing a change to any live, independent
# service path. A service absent from a fresh installation has no prior bind.
check_existing_bind() {
  local service=$1 target=$2 path=$3 container current
  container=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$service") ||
    block "cannot inspect $service"
  [[ -n $container ]] || return 0
  [[ $container != *$'\n'* && -n $path && -d $path ]] || block "ambiguous service or missing $service host path"
  current=$(docker inspect --format \
    "{{range .Mounts}}{{if and (eq .Destination \"$target\") (eq .Type \"bind\")}}{{.Source}}{{end}}{{end}}" "$container") ||
    block "cannot inspect the running $service bind"
  [[ $current == "$path" ]] || block "configured $service storage differs from the running service"
}
check_existing_bind opensearch /usr/share/opensearch/data "$INDEX"
check_existing_bind embedder /root/.ollama "$MODELS"
check_existing_bind broker /run/secrets/pcp-broker "$BROKER"

# A running db container of this project that is NOT on DATA_DIR means the
# live cluster is elsewhere; recreating it now would switch to a stale copy.
RUNNING_DB=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.service=db)
if [[ -n "$RUNNING_DB" ]]; then
  [[ "$RUNNING_DB" != *$'\n'* ]] || block "more than one running project database"
  CURRENT_SOURCE=$(docker inspect "$RUNNING_DB" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}:{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}')
  if [[ "$CURRENT_SOURCE" != "bind:$DATA_DIR" ]]; then
    block "the running database uses $CURRENT_SOURCE, not $DATA_DIR. Stop the stack, copy the data (docs/deployment-jenkins.md, storage migration), then deploy"
  fi
fi

check_task_assets "$RUNNING_APP" "$RUNNING_DB" "$BLOBS" "$ASSETS" "$DATA_DIR" "$BROKER" "$ADAPTERS" "$INDEX" "$MODELS"
if [[ $ASSET_MODE != active ]]; then
  [[ ${1:-} != --require-task-bind ]] || block "new application did not mount its private task directory"
  [[ $(probe_bind "$ASSETS") == empty ]] || block "Docker cannot verify an empty initial private directory"
fi
echo "Storage verified: PCP.Jenkins/storage — private task directory ($ASSET_MODE)"

STATE=$(probe_bind "$DATA_DIR") ||
  block "the database bind is missing, unreadable or contains unrecognized data"
case "$STATE" in
  cluster\ *)
    # A cold database can already contain task_assets. Starting the app
    # with an empty directory would hide the previously stored objects.
    if [[ $ASSET_MODE == initial && -z $RUNNING_DB ]]; then
      block "offline cluster has no verified task-file bind. Verify the existing storage and database before bringing up the app"
    fi
    read -r _ OWNER PG <<<"$STATE"
    [[ "$OWNER" == "70:70" ]] || echo "Storage warning: PCP.Jenkins/storage — $DATA_DIR is owned by $OWNER, expected 70:70 (postgres in postgres:16-alpine)" >&2
    echo "Storage verified: PCP.Jenkins/storage — PostgreSQL $PG cluster present in bind mount $DATA_DIR"
    ;;
  empty)
    require_no_legacy_cluster
    [[ "${PCP_POSTGRES_ALLOW_EMPTY_INIT:-}" == "1" ]] || block "$DATA_DIR is empty; set PCP_POSTGRES_ALLOW_EMPTY_INIT=1 only for a brand-new install"
    echo "Storage verified: PCP.Jenkins/storage — empty $DATA_DIR accepted for a new install (PCP_POSTGRES_ALLOW_EMPTY_INIT=1)"
    ;;
  *)
    block "unexpected result from database storage probe"
    ;;
esac
