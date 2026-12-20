#!/usr/bin/env bash
# Make a self-contained OpenClaw extension in an empty output directory.
set -euo pipefail
out=${1:?Pass an empty output directory for the ContextShare extension}
mkdir -p -- "$out"
out=$(cd "$out" && pwd -P)
[[ -z "$(ls -A "$out")" ]] || { echo "Cannot stage ContextShare for OpenClaw because the output directory contains files." >&2; exit 1; }
cd "$(dirname "$0")/../.."
mkdir "$out/lib"
cp adapters/openclaw/{index.js,openclaw.plugin.json,package.json,README.md} "$out/"
for module in adapters/openclaw/lib/*.{js,mjs}; do
  [[ $module == *.test.* ]] || cp "$module" "$out/lib/"
done
cp adapters/codex/lib/action-{details,detail-contract}.mjs "$out/lib/"
printf '%s\n' 'export { actionDetails } from "./action-details.mjs";' > "$out/lib/shared-actions.mjs"
