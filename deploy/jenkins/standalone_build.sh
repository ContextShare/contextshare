#!/usr/bin/env bash
set -Eeuo pipefail
version=$(tr -d '\r\n' < VERSION)
export STANDALONE_IMAGE="pcp-standalone:v$version-jenkins.${BUILD_NUMBER:?}"
[[ ! -e .pcp-components && ${GIT_COMMIT:?} == "$(git rev-parse HEAD)" ]]
trap 'docker image rm "$STANDALONE_IMAGE" >/dev/null 2>&1 || true' EXIT
timeout 20m docker buildx build --builder pcp-jenkins --load --progress=plain \
  --build-arg PCP_COMPONENT_MODE=standalone --build-arg APP_VERSION="$version" \
  --build-arg GIT_COMMIT="$GIT_COMMIT" -t "$STANDALONE_IMAGE" .
docker run --rm --network none "$STANDALONE_IMAGE" node -e '
  const {mode, manifest} = require("./components.json");
  if (mode !== "standalone" || Object.keys(manifest).length) process.exit(1);
  for (const name of ["approval","artifacts","rules","search","stats"]) {
    if (require("fs").existsSync("node_modules/@contextshare/context" + name)) process.exit(1);
  }'
timeout 5m bash deploy/jenkins/standalone_test.sh
