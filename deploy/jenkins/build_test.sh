#!/usr/bin/env bash
set -Eeuo pipefail
export BUILDX_BUILDER=pcp-jenkins
ENV_FILE=${1:?Environment file path required}
AVAILABLE_KB=$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)
if (( AVAILABLE_KB < 12000000 )); then
  echo 'Build blocked: PCP.Jenkins/resources — less than 12 GB RAM is available for the capped worker.' >&2
  exit 1
fi
if ! docker buildx inspect pcp-jenkins >/dev/null 2>&1; then
  docker buildx create --name pcp-jenkins --driver docker-container \
    --driver-opt memory=8g,cpu-period=100000,cpu-quota=400000,default-load=true \
    --buildkitd-flags '--oci-max-parallelism=1'
fi
timeout 3m docker buildx inspect pcp-jenkins --bootstrap
VERSION=$(tr -d '\r\n' < VERSION)
TAG="v${VERSION}-jenkins.${BUILD_NUMBER:-local}"
CI_IMAGE="pcp-ci:$TAG"
# The build context excludes private env files. Runtime secrets never enter builds.
timeout 30m docker buildx build --builder pcp-jenkins --load --progress=plain \
  --target builder --build-arg PCP_COMPONENT_MODE=published --label "org.opencontainers.image.revision=${GIT_COMMIT:-}" --build-arg APP_VERSION="$VERSION" --build-arg GIT_COMMIT="${GIT_COMMIT:-}" -t "$CI_IMAGE" .
timeout 5m docker run --rm --memory=2g --cpus=2 \
  -e NODE_OPTIONS=--max-old-space-size=1280 "$CI_IMAGE" npm run typecheck
mkdir -p reports
suites=()
if [[ ${INTEGRATION_ONLY:-false} == true ]]; then
  suites=(tests/component-sources.test.ts tests/approval-contract.test.ts tests/media.test.ts
    tests/rules-preview.test.ts tests/session-search.test.ts tests/session-stats.test.ts
    tests/stats-forest-ui.test.ts tests/stats-window.test.ts)
fi
test -f adapters/session-import/projects-lib.mjs
timeout 10m docker run --rm --memory=2g --cpus=2 \
  -v "$PWD/adapters/core:/app/adapters/core:ro" \
  -v "$PWD/adapters/codex/lib:/app/adapters/codex/lib:ro" \
  -v "$PWD/adapters/claude-code/hooks/task-context.mjs:/app/adapters/claude-code/hooks/task-context.mjs:ro" \
  -v "$PWD/adapters/opencode/task-context.mjs:/app/adapters/opencode/task-context.mjs:ro" \
  -v "$PWD/adapters/session-import/projects-lib.mjs:/app/adapters/session-import/projects-lib.mjs:ro" \
  -v "$PWD/reports:/reports" "$CI_IMAGE" npm run test:run -- "${suites[@]}" \
  --exclude 'tests/*-db.test.ts' --maxWorkers=2 --minWorkers=1 \
  --reporter=default --reporter=junit --outputFile=/reports/pcp-junit.xml
# A test-only build never copies the private deployment file into the workspace.
if [[ ${TEST_ONLY:-} == true ]]; then
  : > "$ENV_FILE"
  export PCP_VERSION="$VERSION" PCP_IMAGE="pcp-test-runner:$TAG" PCP_BUILD_COMMIT="${GIT_COMMIT:?}"
fi
timeout 20m docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f deploy/compose.components.yml \
  -f deploy/jenkins/compose.override.yml build app

image="personal-context-protocol:$TAG"
if [[ $TEST_ONLY == true ]]; then image="pcp-test-runner:$TAG"; fi
docker run --rm --network none "$image" node deploy/jenkins/check_component_output.mjs published
docker run -i --rm --network none "$image" node -e '
 const assert = require("node:assert/strict");
 const live = require("./components.json");
 assert.equal(live.mode, "published");
 assert.deepEqual(live.manifest, JSON.parse(require("node:fs").readFileSync(0)));
 console.log("Verified runtime manifest", Object.keys(live.manifest));' - < .pcp-components/components.json
