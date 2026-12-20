#!/usr/bin/env bash
# A test run and isolated restore can take several minutes. Only the
# revision still at the tip of the configured main branch may go live.
set -Eeuo pipefail
blocked() {
  printf 'Deployment blocked: PCP.Jenkins/source verification — %s\n' "$1" >&2
  exit 1
}
[[ ${GIT_COMMIT:-} =~ ^[0-9a-f]{40}$ ]] || blocked 'the Jenkins revision is missing or invalid'
head=$(git rev-parse --verify 'HEAD^{commit}' 2>/dev/null) || blocked 'the checkout cannot be verified'
[[ $head == "$GIT_COMMIT" ]] || blocked 'the checked-out revision changed during the build'
git diff --quiet --ignore-submodules=all HEAD -- 2>/dev/null || blocked 'tracked files changed after checkout'
if git cat-file -e HEAD:lib 2>/dev/null; then
  bash lib/ci/check-pin.sh || blocked 'the shared CDK differs from the tested revision'
fi
export GIT_TERMINAL_PROMPT=0
for attempt in 1 2 3; do
  if remote=$(timeout 15s git ls-remote --exit-code --refs origin refs/heads/main 2>/dev/null); then
    [[ $remote == "$GIT_COMMIT"$'\t'refs/heads/main ]] ||
      blocked 'origin/main advanced or no longer matches the tested commit'
    printf 'Verified release source %s against origin/main.\n' "$head"
    exit 0
  fi
  if [[ $attempt != 3 ]]; then sleep 2; fi
done
blocked 'unable to confirm the current origin/main revision'
