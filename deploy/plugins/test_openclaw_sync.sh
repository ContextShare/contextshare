#!/usr/bin/env bash
# Local smoke test. Only the temporary Docker shim sees deployment commands.
set -euo pipefail
cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export OPENCLAW_GATEWAY_CONTAINER=fixture-gateway
export OPENCLAW_PCP_PLUGIN_DIR="$scratch/extension"
export PCP_PLUGIN_BACKUP_DIR="$scratch/backups"
export OPENCLAW_REQUIRED_CHANNELS='telegram openclaw-weixin'
export RESTARTS="$scratch/restarts"
mkdir "$scratch/bin"
export PATH="$scratch/bin:$PATH"

bash deploy/plugins/stage_openclaw.sh "$scratch/staged"
if bash deploy/plugins/stage_openclaw.sh "$scratch/staged" 2>/dev/null; then
  echo "Nonempty staging directory accepted" >&2
  exit 1
fi
(
  cd "$scratch/staged"
  [[ ! -e test && ! -e node_modules ]]
  node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import register from "./index.js";
import { actionDetails } from "./lib/shared-actions.mjs";
const manifest = JSON.parse(readFileSync("openclaw.plugin.json"));
assert.equal(manifest.version, JSON.parse(readFileSync("package.json")).version);
assert.equal(typeof register, "function");
assert.deepEqual(actionDetails({name:"exec_command",arguments:{command:"npm test"}}).commands, ["npm test"]);
JS
)

cat > "$scratch/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
dest=$OPENCLAW_PCP_PLUGIN_DIR
case $1 in
  inspect) echo healthy ;;
  restart) echo restart >> "$RESTARTS" ;;
  logs)
    [[ $2 == --since && -n $3 ]]
    if [[ $MODE != unloaded ]]; then echo "openclaw-pcp ready: 0 queued item(s)."; fi ;;
  cp)
    [[ $2 == "fixture-gateway:$dest/." && $3 == "$PCP_PLUGIN_BACKUP_DIR/"* && $MODE != backup-error ]]
    cp -R "$dest/." "$3" ;;
  exec)
    shift
    if [[ $1 == -w ]]; then [[ $2 == "$dest" ]]; cd "$2"; shift 2; fi
    if [[ $1 == -i ]]; then shift; fi
    [[ $1 == fixture-gateway ]]
    shift
    case $1 in
      node)
        if [[ ${3:-} == channels ]]; then
          echo '{"channels":{"telegram":{"running":true},"openclaw-weixin":{"running":true}}}'
        fi ;;
      sh)
        if [[ $MODE == partial ]]; then
          tar -xf - -C "$dest" index.js lib/measurements.js
          exit 1
        fi
        "$@" ;;
      test|sha256sum|tar|rm|rmdir) "$@" ;;
      *) exit 2 ;;
    esac ;;
  *) exit 2 ;;
esac
MOCK
chmod +x "$scratch/bin/docker"
[[ $(command -v docker) == "$scratch/bin/docker" ]]
mkdir -p "$scratch/previous/lib"
echo original > "$scratch/previous/index.js"
echo original > "$scratch/previous/lib/client.js"
echo keep > "$scratch/previous/.other"
sync_plugin() {
  MODE=$1 bash deploy/plugins/sync_openclaw_pcp.sh > "$scratch/log" 2>&1
}
if sync_plugin unloaded; then exit 1; fi
[[ ! -e $OPENCLAW_PCP_PLUGIN_DIR && $(wc -l < "$RESTARTS") == 2 ]]
echo "Verified rollback of a failed first installation"
cp -R "$scratch/previous" "$OPENCLAW_PCP_PLUGIN_DIR"
for scenario in backup-error partial unloaded; do
  : > "$RESTARTS"
  if sync_plugin "$scenario"; then
    echo "Deployment unexpectedly succeeded in $scenario" >&2
    exit 1
  fi
  diff -r "$scratch/previous" "$OPENCLAW_PCP_PLUGIN_DIR"
  case $scenario in
    backup-error) [[ ! -s $RESTARTS ]] ;;
    partial) [[ $(wc -l < "$RESTARTS") == 1 ]] ;;
    unloaded) [[ $(wc -l < "$RESTARTS") == 2 ]] ;;
  esac
  echo "Verified $scenario preserves the previous extension"
done
: > "$RESTARTS"
sync_plugin success || { cat "$scratch/log"; exit 1; }
diff -r --exclude=.other "$scratch/staged" "$OPENCLAW_PCP_PLUGIN_DIR"
[[ -f "$OPENCLAW_PCP_PLUGIN_DIR/.other" ]]
sync_plugin success
[[ $(wc -l < "$RESTARTS") == 1 ]]
grep -Fq 'Plugin current' "$scratch/log"
echo "Verified staged modules, upgrade and unchanged deployment"
