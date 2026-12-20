#!/usr/bin/env bash
set -Eeuo pipefail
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
