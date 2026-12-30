#!/usr/bin/env bash
# Run every adapters/ plugin test suite in bounded, network-less containers.
# Node suites use the built-in runner (no install). Python suites use unittest
# with the standard library only. The sources are copied inside the container,
# so tests can never write into the checkout.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
NODE_IMAGE=${THIRDPARTY_NODE_IMAGE:-node:22-alpine}
PY_IMAGE=${THIRDPARTY_PYTHON_IMAGE:-python:3.12-alpine}
LIMITS=(--rm --network none --memory=1g --cpus=2)
FAILED=0
echo "--- core protocol (python unittest)"
docker run "${LIMITS[@]}" -v "$PWD/src/pcp:/work/src/pcp:ro" -v "$PWD/tests:/work/tests:ro" \
  -w /work "$PY_IMAGE" python -B -m unittest discover -s tests -v || FAILED=1
[[ -f adapters/core/pcp-client.test.mjs && -f adapters/opencode/project-sync.test.mjs ]] || { echo "PCP adapter test paths are missing" >&2; exit 1; }
for dir in adapters/*/; do
  name=$(basename "$dir")
  if [[ -f "$dir/package.json" ]] || compgen -G "$dir*.test.mjs" >/dev/null || [[ -d "$dir/test" && -n "$(ls "$dir"/test/*.test.js 2>/dev/null)" ]]; then
    echo "--- $name (node --test)"
    modules=()
    if [[ $name == openclaw || $name == session-import ]]; then
      modules+=(-v "$PWD/adapters/codex/lib:/codex/lib:ro")
    fi
    if [[ $name == opencode ]]; then
      modules+=(-v "$PWD/adapters/codex/lib:/codex/lib:ro" -v "$PWD/adapters/session-import/lib.mjs:/session-import/lib.mjs:ro"
                -v "$PWD/adapters/core/task-context.mjs:/core/task-context.mjs:ro")
    fi
    if ! docker run "${LIMITS[@]}" "${modules[@]}" -v "$PWD/$dir:/src:ro" "$NODE_IMAGE" sh -c \
        'cp -r /src /work && cd /work && files=$(find . -path ./node_modules -prune -o \( -name "*.test.js" -o -name "*.test.mjs" \) -print | sort) && node --test $files'; then
      FAILED=1
    fi
  fi
  if compgen -G "$dir/tests/test_*.py" >/dev/null; then
    echo "--- $name (python unittest)"
    if ! docker run "${LIMITS[@]}" -v "$PWD/$dir:/src:ro" "$PY_IMAGE" sh -c \
        'cp -r /src /work && cd /work && python -m unittest discover -s tests -v'; then
      FAILED=1
    fi
  fi
done
if (( FAILED )); then
  echo 'Tests failed: PCP.Jenkins/adapters — a plugin suite failed; see above.' >&2
  exit 1
fi
echo 'Tests passed: PCP.Jenkins/adapters — all plugin suites passed.'
