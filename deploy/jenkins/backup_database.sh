#!/usr/bin/env bash
# Publish a private, restorable release bundle. A manual directory outside
# Jenkins still supports the runbook's database-only migration backup.
set -Eeuo pipefail
set +x
umask 077
source "$(dirname "$0")/task_asset_guard.sh"
fail() { echo "Deployment blocked: PCP.Jenkins/backup — $1" >&2; exit 1; }
[[ $# == 1 && -n $1 ]] || fail 'one backup directory is required'
ROOT=/home/motuariki/Documents/DockerVolumes
RELEASE="$ROOT/backups/personal-context-protocol"
PROJECT=personal-context-protocol
DIR=${1%/}
MODE=manual
if [[ ${TEST_ONLY:-false} == true || -v PCP_BACKUP_TEST_PROJECT ]]; then
  # No default to the live project or live paths, even on a misconfigured CI run.
  PROJECT=${PCP_BACKUP_TEST_PROJECT:-}
  [[ ${TEST_ONLY:-} == true && $PROJECT =~ ^pcp-backup-test-[a-zA-Z0-9_-]+$ ]] ||
    fail 'a dedicated test project and TEST_ONLY=true are required'
  ROOT="$PWD/.tmp-backup-test/$PROJECT"
  [[ $DIR == "$ROOT/backups" ]] || fail 'the test destination is outside the fixture'
  MODE=test
elif [[ -v TEST_ONLY || $DIR == "$RELEASE" || $(realpath -m -- "$DIR") == "$RELEASE" ]]; then
  [[ ${TEST_ONLY:-false} == false && $DIR == "$RELEASE" ]] ||
    fail 'unexpected Jenkins backup destination'
  # The agent and Docker daemon share this exact host bind. A plain directory
  # in the agent layer would disappear on agent replacement.
  awk -v root="$ROOT" '$5 == root && $6 ~ /(^|,)rw(,|$)/ { found=1 } END { exit !found }' \
    /proc/self/mountinfo || fail 'the host DockerVolumes bind is missing or read-only'
  MODE=release
else
  [[ -n $DIR ]] || fail 'empty backup destination'
  mkdir -p -- "$DIR"
  DIR=$(realpath -e -- "$DIR")
fi
if [[ $MODE != manual ]]; then
  [[ -d $DIR && $(realpath -e -- "$DIR") == "$DIR" && $(stat -c '%u:%a' -- "$DIR") == "$EUID:700" ]] ||
    fail 'the backup directory must exist, be private (0700), owned by the writer, and free of symlinks'
fi

service_id() {
  local id
  id=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$1")
  [[ $id =~ ^[0-9a-f]{64}$ ]] || fail "expected exactly one running $1 service"
  printf '%s' "$id"
}
app_mount() {
  local source
  source=$(docker inspect --format \
    "{{range .Mounts}}{{if and (eq .Destination \"$1\") (eq .Type \"bind\")}}{{.Source}}{{end}}{{end}}" "$APP")
  [[ $source == "$ROOT/"* && -d $source && $(realpath -e -- "$source") == "$source" ]] ||
    fail "missing or inaccessible $2 host bind"
  if [[ $MODE == test ]]; then
    [[ $source == "$ROOT/$2" ]] || fail "unexpected $2 fixture path"
  fi
  [[ $DIR/ != "$source/"* && $source/ != "$DIR/"* ]] || fail "$2 overlaps the backup destination"
  printf '%s' "$source"
}

DB=$(service_id db)
if [[ $MODE == test ]]; then
  docker inspect --format '{{range $p, $o := .HostConfig.Tmpfs}}{{println $p}}{{end}}{{range .Mounts}}{{if eq .Type "tmpfs"}}{{println .Destination}}{{end}}{{end}}' \
    "$DB" | grep -Fx /var/lib/postgresql/data >/dev/null || fail 'the test database needs isolated tmpfs storage'
fi
if [[ $MODE != manual ]]; then
  APP=$(service_id app)
  BLOBS=$(app_mount /app/blobs blobs)
  ADAPTERS=$(app_mount /run/pcp-adapters adapters)
  ASSETS="${BLOBS%/*}/task-assets"
  check_task_assets "$APP" "$DB" "$BLOBS" "$ASSETS" "$ADAPTERS" "$DIR"
  if [[ $ASSET_MODE == active ]]; then
    [[ $(app_mount /app/task-assets task-assets) == "$ASSETS" ]] || fail 'unexpected task storage path'
  elif [[ $ASSET_MODE != legacy || $MODE == test ]]; then
    fail 'only a verified pre-050 release may omit the private task bind'
  fi
fi

BUILD=${BUILD_NUMBER:-local}
[[ $BUILD =~ ^[a-zA-Z0-9_-]+$ ]] || fail 'invalid build number'
STAGE=$(mktemp -d -- "$DIR/.pcp-$(date -u +%Y%m%dT%H%M%SZ)-$BUILD-XXXXXXXX")
cleanup() {
  if [[ -n ${STAGE:-} && -d $STAGE ]]; then
    rm -f -- "$STAGE"/{database.dump,postgres.image,blobs.tar,adapters.tar,task-assets.tar,SHA256SUMS}
    rmdir -- "$STAGE"
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

echo 'PCP.Jenkins/backup — exporting the PostgreSQL snapshot'
docker inspect --format '{{.Image}}' "$DB" > "$STAGE/postgres.image"
docker exec "$DB" sh -ceu '
  test "$PG_MAJOR" = 16
  exec pg_dump -Fc --no-owner --no-privileges --no-password --lock-wait-timeout=20s \
    -h /var/run/postgresql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' > "$STAGE/database.dump" 2>/dev/null || fail 'PostgreSQL 16 snapshot failed'
FILES=(database.dump postgres.image)
if [[ $MODE != manual ]]; then
  # Blob files are immutable. Copy them after the snapshot so newly referenced
  # files are present. Archive the policy separately and preserve numeric owners.
  echo 'PCP.Jenkins/backup — archiving persistent media and adapter configuration'
  tar --numeric-owner -C "$BLOBS" -cf "$STAGE/blobs.tar" . 2>/dev/null || fail 'media archive failed'
  tar --numeric-owner -C "$ADAPTERS" -cf "$STAGE/adapters.tar" . 2>/dev/null || fail 'adapter archive failed'
  FILES+=(blobs.tar adapters.tar)
  if [[ $ASSET_MODE == active ]]; then
    # Immutable objects published before a DB commit are safe to archive
    # after the snapshot. Never include an in-progress temporary write.
    tar --numeric-owner --one-file-system --exclude='.*.tmp' -C "$ASSETS" -cf "$STAGE/task-assets.tar" . 2>/dev/null ||
      fail 'task asset archive failed'
    FILES+=(task-assets.tar)
  else
    echo 'PCP.Jenkins/backup — verified pre-050 release with no private task storage'
  fi
  [[ $(service_id app) == "$APP" && $(service_id db) == "$DB" ]] || fail 'the source changed during backup'
fi
(cd "$STAGE" && sha256sum -- "${FILES[@]}" > SHA256SUMS)
bash "$(dirname "$0")/verify_backup.sh" "$STAGE"
FINAL="$DIR/${STAGE##*/.}"
mv -Tn -- "$STAGE" "$FINAL"
[[ ! -e $STAGE ]] || fail 'backup destination already exists'
STAGE=
echo "Backup verified: $FINAL"
