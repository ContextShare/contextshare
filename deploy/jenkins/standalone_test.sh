#!/usr/bin/env bash
# Jenkins only. Run the clean core build on an internal network with ephemeral data.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${STANDALONE_IMAGE:?Missing core build}"
: "${BUILD_NUMBER:?Missing Jenkins build}"
: "${GIT_COMMIT:?Missing SCM revision}"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ && "$(git rev-parse HEAD)" == "$GIT_COMMIT" ]]
[[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$STANDALONE_IMAGE")" == "$GIT_COMMIT" ]]

ID="pcp-standalone-$BUILD_NUMBER-$$"
DB="$ID-db"
APP="$ID-app"
PW="$ID-browser"
cleanup() {
  docker rm -fv "$PW" "$APP" "$DB" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  docker image rm "$ID:browser" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

source deploy/jenkins/test_fixture.sh
prepare_browser_fixture
start_fixture_database 45
# Run the core-only branches of the permission and restored-data tests on
# loopback. Their safety checks accept only a local or disposable test server.
export PCP_TEST_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/pcp_test"
docker run --rm --network "container:$DB" --memory=2g --cpus=2 -e PCP_TEST_DATABASE_URL \
  "${STANDALONE_TEST_IMAGE:?}" ./node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=2 \
  --hookTimeout=30000 tests/component-sources.test.ts tests/core-search.test.ts \
  tests/root-context-db.test.ts tests/projects-db.test.ts tests/session-health-db.test.ts
docker run -d --name "$APP" --network "$ID" --memory=1536m --cpus=2 \
  -e DATABASE_URL -e PCP_INSTANCE_SECRET -e PCP_BUILD_TARGET=jenkins-ci \
  -e PCP_APP_URL=http://127.0.0.1:3000 \
  "$STANDALONE_IMAGE" sleep 360 >/dev/null
[[ -z $(docker port "$APP") ]]
docker exec -e PCP_ADMIN_TOKEN "$APP" node scripts/deploy-init.js --startup >/dev/null
docker exec -d "$APP" sh -c 'npm run start -- -H 127.0.0.1 -p 3000 >/tmp/app.log 2>&1'
trap 'docker exec "$APP" grep -E "Unable to|Error:|refused" /tmp/app.log | tail -10 || true' ERR
docker run --rm --name "$PW" --network "container:$APP" --shm-size=512m --memory=2g --cpus=2 \
  -e DATABASE_URL -e GIT_COMMIT -e PCP_INSTANCE_SECRET \
  --mount "type=bind,src=$PWD/deploy/jenkins/standalone_browser.mjs,dst=/checks/run.mjs,readonly" \
  "$ID:browser" node /checks/run.mjs
echo "Core standalone smoke passed for $GIT_COMMIT"
