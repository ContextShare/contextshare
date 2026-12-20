#!/usr/bin/env bash
# Exercise the release tools without installing or publishing the generated plugin.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
[[ "$(git rev-parse HEAD)" == "${GIT_COMMIT:?}" ]]
mkdir -m 700 reports/codex
docker run --rm --network none --memory=1g --cpus=2 --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD/reports/codex,dst=/verified" \
  -v "$PWD/.git:/code/.git:ro" -v "$PWD/.agents/plugins:/code/.agents/plugins:ro" \
  -v "$PWD/scripts/plugins:/code/scripts/plugins:ro" -v "$PWD/adapters/codex:/code/adapters/codex:ro" \
  -w /code -e GIT_COMMIT node:22-bookworm sh -ec '
    node scripts/plugins/package-codex.mjs /tmp/plugins
    (umask 077 && node scripts/plugins/package-codex.mjs /tmp/rebuilt)
    cmp /tmp/plugins/SHA256SUMS /tmp/rebuilt/SHA256SUMS
    echo "Verified reproducible Codex archive with different staging permissions."
    cd /tmp/plugins
    sha256sum --check SHA256SUMS
    mkdir check
    tar -xzf pcp-codex-v*.tar.gz -C check
    cd check/pcp-codex-v*
    test -f adapters/codex/bin/pcp-approval.mjs
    test -s adapters/codex/lib/rollout-reader.mjs
    test -s adapters/codex/lib/session-stats.mjs
    test -s adapters/codex/lib/stats-sync.mjs
    test -s adapters/codex/lib/native-stats.mjs
    test -s adapters/codex/lib/action-details.mjs
    test -s adapters/codex/lib/action-detail-contract.mjs
    test -s adapters/codex/lib/windows-presence.mjs
    test -s adapters/codex/lib/watch-target.mjs
    test -s adapters/codex/skills/contextshare-approval/SKILL.md
    test -s adapters/codex/hooks/before-input.mjs
    test -s adapters/codex/lib/capabilities.mjs
    node -e "if (require(\"./release.json\").source_sha !== process.env.GIT_COMMIT) process.exit(1)"
    node install.mjs --verify-only
    cp /tmp/plugins/pcp-codex-v*.tar.gz /tmp/plugins/SHA256SUMS /verified/
  '
