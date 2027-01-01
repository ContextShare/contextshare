#!/usr/bin/env bash
# Run only on the Jenkins Docker worker. Use no production mounts, env or ports.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${BUILD_NUMBER:?Approval checks require Jenkins}"
: "${GIT_COMMIT:?Missing SCM revision}"
[[ "$(git rev-parse HEAD)" == "$GIT_COMMIT" ]]
VERSION=$(tr -d '\r\n' < VERSION)
REPO=personal-context-protocol
if [[ $TEST_ONLY == true ]]; then REPO=pcp-test-runner; fi
IMAGE="$REPO:v$VERSION-jenkins.$BUILD_NUMBER"
sha_label=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE")
if [[ "$sha_label" != "$GIT_COMMIT" ]]; then
  echo 'Application check blocked: Jenkins / runtime image revision differs from checkout' >&2
  exit 1
fi
echo "Testing runtime image $IMAGE at $sha_label"
ID="pcp-approval-$BUILD_NUMBER-$$"
PROJECT="pcp-backup-test-$BUILD_NUMBER-$$"
ROOT="$PWD/.tmp-backup-test/$PROJECT"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ && ! -L "$PWD/.tmp-backup-test" ]]
mkdir -p "$PWD/.tmp-backup-test"
mkdir -m 700 "$ROOT"
mkdir -m 700 "$ROOT/blobs" "$ROOT/adapters" "$ROOT/backups" "$ROOT/task-assets"
echo "Blob fixture" > "$ROOT/blobs/sample.txt"
# A single, shared one-pixel PNG for the protected content route.
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' \
  | base64 -d > "$ROOT/pixel.png"
export PCP_TEST_BLOB_HASH=$(sha256sum "$ROOT/pixel.png" | cut -d' ' -f1)
export PCP_TEST_BLOB_BYTES=$(wc -c < "$ROOT/pixel.png")
mkdir -p "$ROOT/blobs/${PCP_TEST_BLOB_HASH:0:2}"
cp "$ROOT/pixel.png" "$ROOT/blobs/${PCP_TEST_BLOB_HASH:0:2}/$PCP_TEST_BLOB_HASH"
echo '{"groups":[]}' > "$ROOT/adapters/execution-policy.json"
DB="$ID-db"
SEARCH="$ID-search"
APP="$ID-app"
PW="$ID-browser"
WORKER="$ID-notifications"
cleanup() {
  docker rm -fv "$APP" "$DB" "$PW" "$SEARCH" "$WORKER" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  docker image rm "$ID:browser" >/dev/null 2>&1 || true
  rm -rf -- "$ROOT"
  rmdir "$PWD/.tmp-backup-test" 2>/dev/null || true
}
trap cleanup EXIT
echo "Approval CI: $GIT_COMMIT, isolated PostgreSQL restore and browser workflow"
# Install the browser driver separately. The actual test has no external network.
docker buildx build --builder pcp-jenkins --load --progress=plain -t "$ID:browser" - <<'DOCKERFILE'
FROM mcr.microsoft.com/playwright:v1.58.2-noble
WORKDIR /checks
RUN npm install --ignore-scripts --no-audit --no-fund playwright-core@1.58.2 postgres@3.4.9
DOCKERFILE
docker network create --internal "$ID" >/dev/null
# A fresh, unexposed engine. No mapped ports, live index or persistent volume.
export PCP_TEST_SEARCH_URL="http://$SEARCH:9200"
docker run -d --name "$SEARCH" --network "$ID" --memory=2g --cpus=2 \
  --tmpfs /usr/share/opensearch/data:rw,size=512m,mode=1777 \
  -e discovery.type=single-node -e DISABLE_INSTALL_DEMO_CONFIG=true -e DISABLE_SECURITY_PLUGIN=true \
  -e "OPENSEARCH_JAVA_OPTS=-Xms512m -Xmx512m" opensearchproject/opensearch:3.6.0 >/dev/null
random() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
export POSTGRES_PASSWORD=$(random)
export PCP_ADMIN_TOKEN=$(random)
export PCP_INSTANCE_SECRET=$(random)
export PCP_UI_SESSION=$(random)
export PCP_UI_CSRF=$(random)
export PCP_PHONE_SESSION=$(random)
export PCP_PHONE_CSRF=$(random)
export PCP_OTHER_SESSION=$(random)
export PCP_TEST_PLUGIN="pcpi_$(random)"
docker run -d --name "$DB" --network "$ID" --memory=512m --tmpfs /var/lib/postgresql/data \
  --label "com.docker.compose.project=$PROJECT" --label com.docker.compose.service=db \
  -e POSTGRES_PASSWORD -e POSTGRES_USER=postgres -e POSTGRES_DB=pcp_test postgres:16-alpine >/dev/null
for _ in {1..45}; do
  if docker exec "$DB" pg_isready -h 127.0.0.1 -U postgres -d pcp_test >/dev/null; then break; fi
  sleep 1
done
docker exec "$DB" pg_isready -h 127.0.0.1 -U postgres -d pcp_test
docker exec "$DB" createdb -U postgres before_approval
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$DB:5432/pcp_test"
docker run -d --name "$APP" --network "$ID" --network-alias app --memory=1536m --cpus=2 \
  --label "com.docker.compose.project=$PROJECT" --label com.docker.compose.service=app \
  --mount "type=bind,src=$ROOT/blobs,dst=/app/blobs" \
  --mount "type=bind,src=$ROOT/task-assets,dst=/app/task-assets" \
  --mount "type=bind,src=$ROOT/adapters,dst=/run/pcp-adapters,readonly" \
  -e PCP_SEARCH_URL="$PCP_TEST_SEARCH_URL" -e PCP_TEST_SEARCH_INDEX="$SEARCH" \
  -e PCP_BLOB_DIR=/app/blobs -e PCP_BLOB_HOST_DIR="$ROOT/blobs" \
  -e PCP_RULES_DELIVERY="owner-sha256:$(sha reviewer)" \
  -e PCP_SMTP_ALLOWED_HOSTS=smtp.example.test \
  -e PCP_TASK_ASSET_DIR=/app/task-assets -e PCP_TASK_ASSET_HOST_DIR="$ROOT/task-assets" \
  -e DATABASE_URL -e PCP_INSTANCE_SECRET -e PCP_APP_URL=http://127.0.0.1:3000 \
  -e PCP_BREAK_GLASS_ADMIN_LOGIN=1 -e PCP_BUILD_TARGET=jenkins-ci "$IMAGE" sleep 1000 >/dev/null
# Restore the schema that actually preceded the pilot, including a linked row.
export BASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$DB:5432/before_approval"
git archive 629dc22139e36aee13cf3329e8c2490f69eed946 VERSION scripts/deploy-init.js scripts/project-version.js drizzle |
  docker exec -i "$APP" sh -c 'mkdir /app/previous && tar -xf - -C /app/previous'
docker exec -e BASE_URL -e PCP_ADMIN_TOKEN -w /app/previous "$APP" sh -c 'DATABASE_URL=$BASE_URL node scripts/deploy-init.js' >/dev/null
docker exec -i "$DB" psql -U postgres -d before_approval -v ON_ERROR_STOP=1 <<'SQL'
-- Model a Settings-managed credential. No token override reaches the new app.
UPDATE ui_auth SET source='user' WHERE id='ui_1';
INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('reviewer','https://id.test','owner','Test owner');
INSERT INTO tasks(id,title,owner_user_id) VALUES ('tsk_prior','Before migration','reviewer');
INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('ses_prior','Kept on restore','tsk_prior','reviewer');
-- Even an empty Approval session must never fall back to another session.
INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
  VALUES ('msg_decoy','ses_prior',99,'assistant','Context fixture: unrelated session','2030-01-01T00:00:00Z');
SQL
admin_fingerprint() {
  docker exec "$DB" psql -XqAtw -U postgres -d "$1" -v ON_ERROR_STOP=1 \
    -c "SELECT token_hash,salt FROM ui_auth WHERE id='ui_1' AND source='user'" |
    awk 'NF { print; seen++ } END { if (seen!=1) exit 1 }' | sha256sum
}
before_admin=$(admin_fingerprint before_approval)
docker exec "$DB" pg_dump -U postgres -Fc -f /tmp/prior.dump before_approval
docker exec "$DB" pg_restore -U postgres -d pcp_test --exit-on-error /tmp/prior.dump
# Exercise the last shipped schema too. Use a distinct restored database so
# the pre-Approval fixture below still tests all intervening migrations.
echo 'Restoring the 0.4.37 notification schema for a versioned startup check.'
git archive e74fd1ede1cd6ee52d75caac359ba31ca0962928 VERSION scripts/deploy-init.js scripts/project-version.js drizzle |
  docker exec -i "$APP" sh -c 'mkdir /app/previous051 && tar -xf - -C /app/previous051'
docker exec -e BASE_URL -w /app/previous051 "$APP" sh -c 'DATABASE_URL=$BASE_URL node scripts/deploy-init.js' >/dev/null
docker exec -i "$DB" psql -U postgres -d before_approval -v ON_ERROR_STOP=1 <<'SQL'
UPDATE app_instance SET version='0.4.37' WHERE id='instance_1';
INSERT INTO notification_settings(user_id,id,nickname,bark_key,subscriptions)
  VALUES ('reviewer','previous','Fixture','synthetic-no-destination',ARRAY['task.created']);
SQL
docker exec "$DB" createdb -U postgres upgrade_test
docker exec "$DB" pg_dump -U postgres -Fc -f /tmp/prior051.dump before_approval
docker exec "$DB" pg_restore -U postgres -d upgrade_test --exit-on-error /tmp/prior051.dump
upgrade_init() {
  docker exec -e BASE_URL "$APP" sh -c 'DATABASE_URL=${BASE_URL%/*}/upgrade_test node scripts/deploy-init.js "$@"' sh "$@" >/dev/null
}
upgrade_init
docker exec -i "$DB" psql -U postgres -d upgrade_test -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM notification_runtime WHERE id='instance_1' AND version='0.4.37')
     OR NOT EXISTS (SELECT FROM notification_settings WHERE user_id='reviewer' AND id='previous'
       AND nickname='Fixture' AND provider='bark' AND enabled AND bark_key='synthetic-no-destination'
       AND subscriptions=ARRAY['task.created'])
  THEN RAISE EXCEPTION 'Preflight changed runtime baseline or existing Bark settings'; END IF;
END $$;
-- Preserve the restored 0.4.37 marker until the actual startup below.
INSERT INTO notification_settings(user_id,id,nickname,provider,subscriptions)
  VALUES ('reviewer','web','Web','web',ARRAY['pcp.upgraded']);
SQL
upgrade_init
[[ $(docker exec "$DB" psql -XqAtw -U postgres -d upgrade_test -v ON_ERROR_STOP=1 \
  -c "SELECT version FROM notification_runtime WHERE id='instance_1'") == 0.4.37 ]]
upgrade_init --startup
upgrade_init --startup
[[ $(docker exec "$DB" psql -XqAtw -U postgres -d upgrade_test -v ON_ERROR_STOP=1 \
  -c "SELECT version FROM notification_runtime WHERE id='instance_1'") == "$VERSION" ]]
docker exec -i "$DB" psql -U postgres -d upgrade_test -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF (SELECT count(*) FROM notification_inbox i JOIN app_instance a ON i.object_id=a.version
      WHERE i.kind='pcp.upgraded' AND i.user_id='reviewer') <> 1
      OR EXISTS (SELECT FROM notification_deliveries)
  THEN RAISE EXCEPTION 'Repeated startup did not preserve exactly one opt-in upgrade alert'; END IF;
END $$;
SQL
[[ $(admin_fingerprint upgrade_test) == "$before_admin" ]] || { echo 'Prior administrator credential changed' >&2; exit 1; }
echo "Verified 0.4.37 to $VERSION startup, unchanged Bark settings and exactly one opt-in upgrade reminder."
for run in 1 2; do
  echo "Migrating restored fixture (pass $run)"
  docker exec "$APP" node scripts/deploy-init.js >/dev/null
  [[ $(admin_fingerprint pcp_test) == "$before_admin" ]] || { echo 'Settings credential changed during migration' >&2; exit 1; }
done
docker exec -i "$DB" psql -U postgres -d pcp_test -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM sessions WHERE id='ses_prior' AND task_id='tsk_prior'
      AND owner_user_id='reviewer' AND title='Kept on restore') OR to_regclass('approval_questions') IS NULL
      OR to_regclass('approval_request_ids') IS NULL
      OR to_regclass('session_stats') IS NULL
      OR NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='session_stats'
                      AND column_name='action' AND is_nullable='YES')
      OR NOT EXISTS (SELECT FROM users WHERE id='reviewer' AND component_preferences='{}'::jsonb)
      OR (SELECT count(*) FROM schema_migrations WHERE version IN ('046_session_stats', '047_component_preferences', '048_session_stats_timing',
        '049_session_health', '050_task_assets', '051_conditional_rules', '052_notification_providers',
        '053_task_bridges', '054_site_settings', '055_session_stats_details', '056_task_asset_versions')) <> 11
      OR to_regclass('public.task_asset_versions') IS NULL
      OR (SELECT count(*) FROM schema_migrations WHERE version IN ('066_markdown_conditional_rules',
        '067_task_grouping','068_chatgpt_import','069_approval_branch_numbers','070_approval_html_previews',
        '071_approval_preview_projects','072_chatgpt_web_history','073_chatgpt_web_groups',
        '074_approval_auto_policy','075_rule_change_scope')) <> 10
      OR to_regclass('public.chatgpt_web_groups') IS NULL
      OR to_regclass('public.approval_auto_policies') IS NULL
      OR to_regclass('public.rule_task_grouping') IS NULL
      OR to_regclass('public.approval_branch_numbers') IS NULL
      OR to_regclass('public.approval_html_previews') IS NULL
      OR to_regclass('public.approval_preview_projects') IS NULL
      OR NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public'
        AND table_name='chatgpt_import_receipts' AND column_name='ordinal' AND is_nullable='NO')
      OR to_regclass('public.task_bridges') IS NULL
  THEN RAISE EXCEPTION 'Component migrations did not preserve the fixture'; END IF;
END \$\$;
INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('other','https://id.test','other','Other reviewer');
INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at) VALUES
  ('$(sha "$PCP_UI_SESSION")','reviewer','$(sha "$PCP_UI_CSRF")',now()+interval '1 hour'),
  ('$(sha "$PCP_PHONE_SESSION")','reviewer','$(sha "$PCP_PHONE_CSRF")',now()+interval '1 hour'),
  ('$(sha "$PCP_OTHER_SESSION")','other','$(sha "$(random)")',now()+interval '1 hour');
INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
  VALUES ('fixture','reviewer','ci-desktop','Fixture','$(sha "$PCP_TEST_PLUGIN")',
    '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 hour');
SQL
# Start the exact shipped runtime without a PCP_BUILD_COMMIT override.
search_ready() {
  docker exec "$SEARCH" curl -fs 'http://localhost:9200/_cluster/health?wait_for_status=yellow&timeout=3s' \
    | grep -Eq '"status"[ ]*:[ ]*"(yellow|green)"'
}
for _ in {1..60}; do
  if search_ready; then break; fi
  sleep 1
done
search_ready || { echo 'Isolated OpenSearch failed to start' >&2; exit 1; }
echo 'Isolated OpenSearch is ready.'
# Browsers share this container's loopback. The separate notification
# worker needs the app interface on this build's internal network.
[[ $(docker network inspect "$ID" --format '{{.Internal}}') == true ]]
[[ -z $(docker port "$APP") ]]
docker exec -d "$APP" npm run start -- -H 0.0.0.0 -p 3000
export PCP_UI_BASE=http://127.0.0.1:3000
export PCP_TEST_DATABASE_URL="$DATABASE_URL"
# build_test.sh verified this published image's manifest against the staged packages.
PCP_STATS_COMPONENT_VERSION=$(docker exec "$APP" node -p 'require("./components.json").manifest.contextstats.version')
PCP_RULES_COMPONENT_VERSION=$(docker exec "$APP" node -p 'require("./components.json").manifest.contextrules.version')
export PCP_STATS_COMPONENT_VERSION PCP_RULES_COMPONENT_VERSION
run_check() {
  local script=$1
  shift
  echo "Running $script"
  docker run --rm --name "$PW" --network "container:$APP" --shm-size=512m --memory=2g --cpus=2 \
    -e PCP_UI_BASE -e PCP_PLAYWRIGHT_MODULES=/checks/node_modules -e NODE_PATH=/checks/node_modules \
    --mount "type=bind,src=$PWD/reports/codex,dst=/verified,readonly" -v "$PWD/$script:/checks/run.mjs:ro" \
    --mount "type=bind,src=$PWD/deploy/jenkins/browser_fixture.mjs,dst=/checks/browser_fixture.mjs,readonly" \
    "$@" "$ID:browser" sh -ec '
      cd /verified
      sha256sum --check SHA256SUMS
      mkdir /tmp/client
      tar -xzf pcp-codex-v*.tar.gz -C /tmp/client --strip-components=1
      cd /tmp/client
      exec node /checks/run.mjs
    '
}
run_check deploy/jenkins/approval_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF \
  -e PCP_PHONE_SESSION -e PCP_PHONE_CSRF -e PCP_OTHER_SESSION -e PCP_TEST_DATABASE_URL \
  -e PCP_TEST_PLUGIN -e GIT_COMMIT
echo "Approval CI passed for $GIT_COMMIT (synthetic identity, isolated Chromium and real CLI)"

# Use only the job-private app, empty delivery queue and random fixture key.
# Exercise the actual service name, request signature and loopback probe.
[[ $(docker exec "$DB" psql -XqAtw -U postgres -d pcp_test -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM notification_deliveries') == 0 ]]
docker run -d --name "$WORKER" --network "$ID" --memory=256m --cpus=1 \
  -e PCP_INSTANCE_SECRET -e PCP_NOTIFICATION_APP_URL=http://app:3000 \
  "$IMAGE" node scripts/notification-worker.js --compose >/dev/null
for _ in {1..15}; do
  if docker exec "$WORKER" node scripts/notification-worker.js --healthcheck; then break; fi
  sleep 1
done
docker exec "$WORKER" node scripts/notification-worker.js --healthcheck || {
  echo 'Notification CI failed. The isolated worker did not complete an authenticated dispatch poll.' >&2
  exit 1
}
docker rm -f "$WORKER" >/dev/null
echo "Verified the isolated notification worker authenticated to the app before reporting ready."
run_check deploy/jenkins/stats_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF \
  -e PCP_PHONE_SESSION -e PCP_PHONE_CSRF -e PCP_OTHER_SESSION -e PCP_TEST_PLUGIN -e GIT_COMMIT -e PCP_TEST_DATABASE_URL \
  -e PCP_STATS_COMPONENT_VERSION
echo "Stats and Components CI passed for $GIT_COMMIT (synthetic turns and packaged CLI)"
run_check deploy/jenkins/health_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF \
  -e PCP_OTHER_SESSION -e GIT_COMMIT -e PCP_TEST_DATABASE_URL
run_check deploy/jenkins/windows_presence_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF \
  -e PCP_OTHER_SESSION -e PCP_TEST_PLUGIN -e GIT_COMMIT
run_check deploy/jenkins/artifacts_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF \
  -e PCP_PHONE_SESSION -e PCP_PHONE_CSRF -e PCP_OTHER_SESSION -e PCP_TEST_DATABASE_URL \
  -e PCP_TEST_BLOB_HASH -e PCP_TEST_BLOB_BYTES -e GIT_COMMIT
for component in rules forest search task_checklist bridge context_usage context_levels; do
  extra=()
  if [[ $component == rules ]]; then
    extra=(-e PCP_TEST_PLUGIN -e PCP_RULES_COMPONENT_VERSION -v "$PWD/deploy/jenkins/rules_library_browser.mjs:/checks/rules_library_browser.mjs:ro")
  elif [[ $component == context_usage ]]; then
    extra=(-e PCP_STATS_COMPONENT_VERSION)
  fi
  run_check "deploy/jenkins/${component}_browser.mjs" "${extra[@]}" -e PCP_UI_SESSION -e PCP_UI_CSRF \
    -e PCP_PHONE_SESSION -e PCP_PHONE_CSRF -e PCP_OTHER_SESSION -e PCP_TEST_DATABASE_URL \
    -e PCP_TEST_SEARCH_URL -e PCP_TEST_SEARCH_INDEX="$SEARCH" -e GIT_COMMIT
done
run_check deploy/jenkins/chatgpt_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF -e PCP_TEST_DATABASE_URL -e GIT_COMMIT \
  -v "$PWD/adapters/chatgpt/userscript:/checks/chatgpt-userscript:ro" \
  -v "$PWD/deploy/jenkins/chatgpt_script_browser.mjs:/checks/chatgpt_script_browser.mjs:ro"
run_check deploy/jenkins/settings_browser.mjs -e PCP_UI_SESSION -e PCP_UI_CSRF -e PCP_TEST_DATABASE_URL -e GIT_COMMIT -e PCP_ADMIN_TOKEN
run_check deploy/jenkins/notifications_browser.mjs -e PCP_TEST_DATABASE_URL -e GIT_COMMIT
docker exec "$APP" node deploy/jenkins/verify_runtime.js
[[ $(admin_fingerprint pcp_test) == "$before_admin" ]] || { echo 'Settings credential changed on startup' >&2; exit 1; }
echo 'Verified Settings credential preservation across restore, migration replay and runtime startup.'

# The legacy manager and Settings recovery checks use only this job’s throwaway token.
run_check deploy/docker/test-session-sync.mjs -e PCP_BASE_URL="$PCP_UI_BASE" -e PCP_ADMIN_TOKEN
run_check deploy/docker/test-connections-browser.mjs -e PCP_TEST_DATABASE_URL

psql_test() { docker exec -i "$DB" psql -v ON_ERROR_STOP=1 -q -U postgres -d pcp_test "$@"; }
ADMIN_SESSION=$(random); ADMIN_CSRF=$(random); MEMBER_SESSION=$(random); MEMBER_CSRF=$(random)
source deploy/docker/seed-ui.sh
# Test screenshots may contain fixture credentials. Keep them only in memory.
run_check deploy/docker/test-ui-browser.mjs --tmpfs /out:rw,size=128m \
  -e PCP_UI_ADMIN_SESSION="$ADMIN_SESSION" -e PCP_UI_ADMIN_CSRF="$ADMIN_CSRF" \
  -e PCP_UI_MEMBER_SESSION="$MEMBER_SESSION" -e PCP_UI_MEMBER_CSRF="$MEMBER_CSRF"
echo "Session sync, Connections and desktop/phone browser checks passed for $GIT_COMMIT"

echo 'Testing database and file backups on the isolated application'
TEST_ONLY=true PCP_BACKUP_TEST_PROJECT="$PROJECT" bash deploy/jenkins/backup_database.sh "$ROOT/backups"
bundle=("$ROOT"/backups/pcp-*)
[[ "${#bundle[@]}" == 1 && -d "${bundle[0]}" ]]
tar -tf "${bundle[0]}/blobs.tar" | grep -Eq '(^|/)sample.txt$'
tar -tf "${bundle[0]}/adapters.tar" | grep -Eq '(^|/)execution-policy.json$'
tar -tf "${bundle[0]}/task-assets.tar" | grep -E '(^|/)[a-f0-9]{64}$' >/dev/null
echo 'Verified the isolated backup includes blobs, task assets and adapter configuration.'
# Check corruption detection against a private copy of the synthetic archive.
copy="$ROOT/backups/tampered"
cp -a -- "${bundle[0]}" "$copy"
printf 'corruption' >> "$copy/database.dump"
if TEST_ONLY=true PCP_BACKUP_TEST_PROJECT="$PROJECT" bash deploy/jenkins/verify_backup.sh "$copy" >"$ROOT/check.log" 2>&1; then
  echo 'Restore check failed: Jenkins / damaged fixture unexpectedly accepted' >&2
  exit 1
fi
grep -Fq 'SHA256 checksum mismatch' "$ROOT/check.log"
echo 'Verified corrupted backup rejection before restore.'
