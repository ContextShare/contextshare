# Sourced by deployment and release backup. Neither path creates or repairs
# storage. Validate the same host directory and the running app independently.
asset_error() {
  echo "Deployment blocked: PCP.Jenkins/task assets — $1" >&2
  exit 1
}

# Only a pre-050 app and a pre-050 database may lack the new bind. A rollback,
# leftover private files or a partial migration needs an explicit recovery.
pre_asset_database() {
  local db=$1
  [[ -n $db ]] || return 1
  docker exec -i "$db" sh -ceu '
    export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=10000"
    exec psql -XqAtw -v ON_ERROR_STOP=1 -h /var/run/postgresql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
  ' 2>/dev/null <<'SQL' | grep -Fxq t
SELECT to_regclass('public.task_assets') IS NULL
   AND NOT EXISTS (SELECT FROM public.schema_migrations WHERE version='050_task_assets');
SQL
}

check_task_assets() {
  local app=$1 db=$2 blobs=$3 assets=$4
  shift 4
  local current dir other occupied identity
  [[ $assets == /* && $assets != / && $assets != *','* && $assets != *'"'* &&
     ! $assets =~ [[:cntrl:]] && $assets == "${blobs%/*}/task-assets" &&
     $blobs != "$assets" && -d $blobs && $(realpath -e -- "$blobs") == "$blobs" &&
     -d $assets && $(realpath -e -- "$assets") == "$assets" &&
     $(stat -c '%u:%a' -- "$assets") == "$EUID:700" ]] ||
    asset_error 'expected the private 0700 task-assets sibling of the verified media directory, without symlinks'
  for dir in "$blobs" "$@"; do
    [[ -n $dir ]] || continue
    other=$(realpath -m -- "$dir") || asset_error 'cannot resolve a storage directory'
    [[ $other != / && $assets/ != "$other/"* && $other/ != "$assets/"* ]] ||
      asset_error 'private files overlap an existing storage directory'
    if [[ -e $other && $other -ef $assets ]]; then asset_error 'a storage directory aliases private files'; fi
  done
  ASSET_MODE=initial
  if [[ -n $app ]]; then
    current=$(docker inspect --format \
      '{{range .Mounts}}{{if eq .Destination "/app/task-assets"}}{{.Type}}:{{.RW}}:{{.Source}}{{end}}{{end}}' "$app") ||
      asset_error 'cannot inspect the running application'
    if [[ -n $current ]]; then
      [[ $current == "bind:true:$assets" ]] || asset_error 'the running private bind is different or read-only'
      identity=$(stat -c '%d:%i' -- "$assets") || asset_error 'the private bind is inaccessible'
      docker exec "$app" sh -ceu '
        [ "$PCP_TASK_ASSET_DIR" = /app/task-assets ]
        [ "$PCP_TASK_ASSET_HOST_DIR" = "$1" ]
        [ ! -L /app/task-assets ]
        [ -d /app/task-assets ]
        [ -w /app/task-assets ]
        [ "$(stat -c "%d:%i" /app/task-assets)" = "$2" ]
      ' sh "$assets" "$identity" >/dev/null 2>&1 || asset_error 'the running app cannot verify the same private directory'
      ASSET_MODE=active
      return 0
    fi
    docker exec "$app" sh -ceu '
      [ -z "${PCP_TASK_ASSET_DIR+x}${PCP_TASK_ASSET_HOST_DIR+x}" ]
      [ ! -e /app/drizzle/050_task_assets.sql ]
      [ ! -L /app/drizzle/050_task_assets.sql ]
      [ ! -e /app/task-assets ]
      [ ! -L /app/task-assets ]
    ' >/dev/null 2>&1 || asset_error 'the running application expects private storage but has no bind'
    pre_asset_database "$db" || asset_error 'cannot verify a pre-050 database for the first private bind'
    ASSET_MODE=legacy
  elif [[ -n $db ]]; then
    pre_asset_database "$db" || asset_error 'cannot establish a first bind while a migrated or unknown database is running'
  fi
  occupied=$(find "$assets" -mindepth 1 -maxdepth 1 -printf x -quit) ||
    asset_error 'cannot inspect the first private task directory'
  [[ -z $occupied ]] || asset_error 'first deployment requires an empty private directory'
}
