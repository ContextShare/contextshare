#!/usr/bin/env bash
# Read-only drill for an existing bundle. No source database, Docker network,
# host mounts, credentials, running app or Compose project are used here.
set -Eeuo pipefail
set +x
umask 077
CHECKER="$(cd -- "$(dirname -- "$0")" && pwd)/task_asset_archive.py"
fail() { echo "Backup unverified: PCP.Jenkins/restore — $1" >&2; exit 1; }
[[ $# == 1 && -n $1 ]] || fail 'one backup bundle directory is required'
DIR=${1%/}
if [[ ${TEST_ONLY:-false} == true || -v PCP_BACKUP_TEST_PROJECT ]]; then
  PROJECT=${PCP_BACKUP_TEST_PROJECT:-}
  [[ ${TEST_ONLY:-} == true && $PROJECT =~ ^pcp-backup-test-[a-zA-Z0-9_-]+$ &&
     ${DIR%/*} == "$PWD/.tmp-backup-test/$PROJECT/backups" && $(realpath -e -- "$DIR") == "$DIR" ]] ||
    fail 'the restore fixture must be isolated from live backups'
fi
cd -- "$DIR" || fail 'cannot open the backup directory'
FILES=(database.dump postgres.image)
MODE=database
if [[ -e blobs.tar || -e adapters.tar || -e task-assets.tar || -L task-assets.tar || -v TEST_ONLY ]]; then
  FILES+=(blobs.tar adapters.tar)
  MODE=legacy
  if [[ -e task-assets.tar || -L task-assets.tar ]]; then
    FILES+=(task-assets.tar)
    MODE=task_assets_v1
  fi
fi
for file in "${FILES[@]}" SHA256SUMS; do
  [[ -f $file && -s $file && ! -L $file ]] || fail "missing or invalid $file"
done
# Never let a manifest supply paths for the verifier to open.
echo 'PCP.Jenkins/restore — checking archive integrity'
sha256sum -- "${FILES[@]}" | cmp -s - SHA256SUMS || fail 'SHA256 checksum mismatch'
for archive in blobs.tar adapters.tar; do
  if [[ -f $archive ]]; then
    tar -tf "$archive" >/dev/null 2>&1 || fail "invalid $archive"
  fi
done
IMAGE=$(<postgres.image)
[[ $IMAGE =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'invalid PostgreSQL image identity'
# Explicit tmpfs below covers the image's only declared VOLUME. Reject any
# other image layout before Docker can implicitly create an anonymous volume.
VOLUMES=$(docker image inspect --format '{{range $path, $opts := .Config.Volumes}}{{println $path}}{{end}}' "$IMAGE" 2>/dev/null) ||
  fail 'the original PostgreSQL image is not available locally'
[[ $VOLUMES == /var/lib/postgresql/data ]] || fail 'unexpected database image storage layout'

# Use a fresh Unix-socket-only cluster. Keep stdin untouched until pg_restore
# so even the original dump need not be mounted into the container.
DRILL=$(cat <<'SH'
test "$PG_MAJOR" = 16 || exit 20
export PGDATA=/var/lib/postgresql/data/drill PGHOST=/tmp PGPORT=5432 PGUSER=postgres
initdb --no-sync --auth-local=trust --auth-host=scram-sha-256 -D "$PGDATA" </dev/null >/dev/null || exit 21
pg_ctl -w -t 45 -D "$PGDATA" -l /tmp/postgres.log \
  -o "-c listen_addresses= -k /tmp -c shared_buffers=32MB -c max_connections=12" start </dev/null >/dev/null || exit 22
trap 'pg_ctl -w -t 15 -m immediate -D "$PGDATA" stop >/dev/null' EXIT
createdb -w -T template0 pcp_restore </dev/null >/dev/null || exit 23
pg_restore -w --exit-on-error --single-transaction --no-owner --no-privileges -d pcp_restore >/dev/null || exit 24
psql -XqAtw -v ON_ERROR_STOP=1 -d pcp_restore <<'SQL' | grep -qx t || exit 25
SELECT EXISTS (SELECT FROM public.app_instance WHERE id='instance_1' AND version <> '')
  AND EXISTS (SELECT FROM public.ui_auth WHERE id='ui_1')
  AND EXISTS (SELECT FROM public.schema_migrations)
  AND to_regclass('public.sessions') IS NOT NULL
  AND to_regclass('public.tasks') IS NOT NULL;
SQL
# Send a framed list of opaque hash paths and lengths to the checker only.
# Never print raw keys, filenames or contents, even on a failed drill.
psql -XqAtw -v ON_ERROR_STOP=1 -d pcp_restore <<'SQL' || exit 26
SET search_path=pg_catalog;
SELECT to_regclass('public.task_assets') IS NOT NULL AS installed \gset
\if :installed
SELECT 'task_assets_v1' WHERE EXISTS (SELECT FROM public.schema_migrations
  WHERE version='050_task_assets' AND checksum='task_assets_v1');
SELECT encode(sha256(convert_to(owner_user_id,'UTF8')),'hex') || '/' ||
       encode(sha256(convert_to(task_id,'UTF8')),'hex') || '/' || sha256 || ' ' || size_bytes
FROM public.task_assets;
-- Pre-056 backups only contain the current pointers. Require the ledger
-- and table to agree and cover every retained revision after migration.
SELECT to_regclass('public.task_asset_versions') IS NOT NULL AS history \gset
\if :history
SELECT 'invalid' WHERE NOT EXISTS (SELECT FROM public.schema_migrations
  WHERE version='056_task_asset_versions' AND checksum='task_asset_versions_v1')
  OR EXISTS (SELECT FROM public.task_assets a WHERE NOT EXISTS (
    SELECT FROM public.task_asset_versions v
    WHERE v.asset_id=a.id AND v.version=a.version AND v.sha256=a.sha256 AND v.size_bytes=a.size_bytes));
SELECT DISTINCT encode(sha256(convert_to(a.owner_user_id,'UTF8')),'hex') || '/' ||
       encode(sha256(convert_to(a.task_id,'UTF8')),'hex') || '/' || v.sha256 || ' ' || v.size_bytes
FROM public.task_asset_versions v JOIN public.task_assets a ON a.id=v.asset_id
WHERE v.version <> a.version;
\else
SELECT 'invalid' WHERE EXISTS (SELECT FROM public.schema_migrations WHERE version='056_task_asset_versions');
\endif
\else
SELECT 'legacy' WHERE NOT EXISTS (SELECT FROM public.schema_migrations WHERE version='050_task_assets');
\endif
SELECT 'complete';
SQL
SH
)
echo 'PCP.Jenkins/restore — restoring into isolated PostgreSQL 16 and checking application metadata'
ID=$(docker create --pull=never --network none --read-only --user postgres --log-driver none \
  --memory=1g --cpus=1 --cap-drop=ALL --security-opt=no-new-privileges \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nodev,nosuid,mode=1777,size=768m \
  --tmpfs /tmp:rw,noexec,nodev,nosuid,mode=1777,size=32m \
  -i --entrypoint sh "$IMAGE" -ceu "$DRILL") || fail 'could not create the restore container'
cleanup() { docker rm -f "$ID" >/dev/null 2>&1 || fail 'could not discard the isolated restore container'; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# Never log SQL, credentials or archive contents, including failed row values.
rc=0
timeout -k 10s 3m docker start -ai "$ID" < database.dump 2>/dev/null |
  python3 "$CHECKER" "$MODE" || rc=$?
case $(docker inspect --format '{{.State.Status}}:{{.State.ExitCode}}' "$ID") in
  exited:0) [[ $rc == 0 ]] || fail 'archive stream or private task files failed verification' ;;
  exited:20) fail 'the database image must be PostgreSQL 16' ;;
  exited:21) fail 'isolated cluster initialization failed' ;;
  exited:22) fail 'isolated PostgreSQL startup failed' ;;
  exited:23) fail 'scratch database creation failed' ;;
  exited:24) fail 'pg_restore failed' ;;
  exited:25) fail 'restored application metadata failed validation' ;;
  exited:26) fail 'restored task asset metadata failed validation' ;;
  *) fail 'the isolated check failed or timed out' ;;
esac
echo 'PCP.Jenkins/restore — archive and application metadata verified'
if [[ $MODE == task_assets_v1 ]]; then echo 'PCP.Jenkins/restore — private files and retained versions verified against the database'; fi
