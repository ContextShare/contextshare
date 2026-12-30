#!/usr/bin/env bash
set -Eeuo pipefail
# Exercise the exact shared controls that the app and components consume.
# Only the pinned library is mounted. Leave the checked-out submodule clean.
timeout 4m docker run --rm --memory=1g --cpus=2 -v "$PWD/lib:/cdk:ro" \
  node:22-bookworm-slim sh -ec 'mkdir /tmp/ui && cd /tmp/ui &&
    cp -R /cdk/package*.json /cdk/tsconfig.json /cdk/ui /cdk/test . &&
    npm ci --ignore-scripts --no-audit --no-fund && npm test'
version=$(tr -d '\r\n' < VERSION)
export STANDALONE_IMAGE="pcp-standalone:v$version-jenkins.${BUILD_NUMBER:?}"
[[ ! -e .pcp-components && ${GIT_COMMIT:?} == "$(git rev-parse HEAD)" ]]
export STANDALONE_TEST_IMAGE="pcp-core-tests:v$version-jenkins.$BUILD_NUMBER"
trap 'docker image rm "$STANDALONE_IMAGE" "$STANDALONE_TEST_IMAGE" >/dev/null 2>&1 || true' EXIT
timeout 20m docker buildx build --builder pcp-jenkins --load --progress=plain \
  --build-arg PCP_COMPONENT_MODE=standalone --build-arg APP_VERSION="$version" \
  --build-arg GIT_COMMIT="$GIT_COMMIT" -t "$STANDALONE_IMAGE" .
docker run --rm --network none "$STANDALONE_IMAGE" node deploy/jenkins/check_component_output.mjs standalone
timeout 5m docker buildx build --builder pcp-jenkins --load --progress=plain --target builder \
  --build-arg PCP_COMPONENT_MODE=standalone --build-arg APP_VERSION="$version" \
  -t "$STANDALONE_TEST_IMAGE" .
timeout 5m bash deploy/jenkins/standalone_test.sh
