#!/usr/bin/env bash
# Run only on the Jenkins Docker worker. Use no production mounts, env or ports.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
: "${BUILD_NUMBER:?Approval checks require Jenkins}"
: "${GIT_COMMIT:?Missing SCM revision}"
[[ "$(git rev-parse HEAD)" == "$GIT_COMMIT" ]]
VERSION=$(tr -d '\r\n' < VERSION)
IMAGE="pcp-ci:v$VERSION-jenkins.$BUILD_NUMBER"
ID="pcp-approval-$BUILD_NUMBER-$$"
DB="$ID-db"
APP="$ID-app"
PW="$ID-browser"
cleanup() {
  docker rm -fv "$APP" "$DB" "$PW" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  docker image rm "$ID:browser" >/dev/null 2>&1 || true
}
trap cleanup EXIT
echo "Approval CI: $GIT_COMMIT, isolated PostgreSQL restore and browser workflow"
# Install the browser driver separately. The actual test has no external network.
docker build --load --progress=plain -t "$ID:browser" - <<'DOCKERFILE'
FROM mcr.microsoft.com/playwright:v1.58.2-noble
WORKDIR /checks
RUN command -v curl && npm install --ignore-scripts --no-audit --no-fund playwright-core@1.58.2
DOCKERFILE
docker network create --internal "$ID" >/dev/null
random() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
sha() { printf %s "$1" | sha256sum | cut -d' ' -f1; }
export POSTGRES_PASSWORD=$(random)
export PCP_ADMIN_TOKEN=$(random)
export PCP_INSTANCE_SECRET=$(random)
export PCP_UI_SESSION=$(random)
export PCP_UI_CSRF=$(random)
export PCP_TEST_PLUGIN="pcpi_$(random)"
docker run -d --name "$DB" --network "$ID" --memory=512m --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_PASSWORD -e POSTGRES_DB=before_approval postgres:16-alpine >/dev/null
for _ in {1..45}; do
  if docker exec "$DB" pg_isready -h 127.0.0.1 -U postgres -d before_approval >/dev/null; then break; fi
  sleep 1
done
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$DB:5432/pcp_test"
docker run -d --name "$APP" --network "$ID" --memory=1536m --cpus=2 \
  -e DATABASE_URL -e PCP_ADMIN_TOKEN -e PCP_INSTANCE_SECRET -e PCP_APP_URL=http://127.0.0.1:3000 \
  -e PCP_BUILD_COMMIT="$GIT_COMMIT" -e PCP_BUILD_TARGET=jenkins-ci "$IMAGE" sleep 900 >/dev/null
# Restore the schema that actually preceded the pilot, including a linked row.
export BASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$DB:5432/before_approval"
git archive 629dc22139e36aee13cf3329e8c2490f69eed946 VERSION scripts/deploy-init.js scripts/project-version.js drizzle |
  docker exec -i "$APP" sh -c 'mkdir /app/previous && tar -xf - -C /app/previous'
docker exec -e BASE_URL -w /app/previous "$APP" sh -c 'DATABASE_URL=$BASE_URL node scripts/deploy-init.js' >/dev/null
docker exec -i "$DB" psql -U postgres -d before_approval -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('reviewer','https://id.test','owner','Test owner');
INSERT INTO tasks(id,title,owner_user_id) VALUES ('tsk_prior','Before migration','reviewer');
INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('ses_prior','Kept on restore','tsk_prior','reviewer');
SQL
docker exec "$DB" pg_dump -U postgres -Fc -f /tmp/prior.dump before_approval
docker exec "$DB" createdb -U postgres pcp_test
docker exec "$DB" pg_restore -U postgres -d pcp_test --exit-on-error /tmp/prior.dump
for run in 1 2; do
  echo "Migrating restored fixture (pass $run)"
  docker exec "$APP" node scripts/deploy-init.js >/dev/null
done
docker exec -i "$DB" psql -U postgres -d pcp_test -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM sessions WHERE id='ses_prior' AND task_id='tsk_prior'
      AND owner_user_id='reviewer' AND title='Kept on restore') OR to_regclass('approval_questions') IS NULL
  THEN RAISE EXCEPTION 'Approval migration did not preserve the fixture'; END IF;
END \$\$;
INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at) VALUES
  ('$(sha "$PCP_UI_SESSION")','reviewer','$(sha "$PCP_UI_CSRF")',now()+interval '1 hour');
INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
  VALUES ('fixture','reviewer','ci-desktop','Fixture','$(sha "$PCP_TEST_PLUGIN")',
    '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 hour');
SQL
docker exec -d "$APP" node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000
docker run --name "$PW" --network "container:$APP" --shm-size=512m --memory=2g --cpus=2 \
  -e PCP_UI_SESSION -e PCP_UI_CSRF -e PCP_TEST_PLUGIN -e GIT_COMMIT \
  -v "$PWD/adapters/codex:/adapter:ro" \
  -v "$PWD/deploy/jenkins/approval_browser.mjs:/checks/approval_browser.mjs:ro" \
  "$ID:browser" node /checks/approval_browser.mjs
echo "Approval CI passed for $GIT_COMMIT (synthetic identity, isolated Chromium and real CLI)"
