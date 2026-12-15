#!/usr/bin/env bash
# Only the two disposable tags from this run. Leave releases and caches intact.
set -Eeuo pipefail
[[ "${TEST_ONLY:-}" == true && "${BUILD_NUMBER:-}" =~ ^[0-9]+$ && "${GIT_COMMIT:-}" =~ ^[a-f0-9]{40}$ ]]
version=$(tr -d '\r\n' < VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]
for image in pcp-ci pcp-test-runner; do
  tag="$image:v$version-jenkins.$BUILD_NUMBER"
  sha=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$tag" 2>/dev/null || true)
  if [[ "$sha" == "$GIT_COMMIT" ]]; then
    docker image rm "$tag" >/dev/null
    echo "Removed temporary image tag $tag"
  fi
done
