#!/usr/bin/env bash
# Run on the Linux ARM64 Jenkins worker after test_package.sh. The networked
# container sees only an empty tools directory. All profiles live in tmpfs.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/../.."
ROOT=$(pwd -P)
[[ $ROOT != / && $ROOT == "${WORKSPACE:?Jenkins workspace required}" && ${BUILD_NUMBER:-} =~ ^[0-9]+$ ]]
[[ ${GIT_COMMIT:-} =~ ^[0-9a-f]{40}$ && $(realpath -e reports/codex) == "$ROOT/reports/codex" ]]
SCRATCH=$(mktemp -d -- "$ROOT/.tmp-codex-install-XXXXXXXXXXXX")
cleanup() {
  [[ $SCRATCH == "$ROOT"/.tmp-codex-install-???????????? && ! -L $SCRATCH && -O $SCRATCH ]] || return 1
  rm -rf --one-file-system -- "$SCRATCH"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir "$SCRATCH/tools"
RUN=(docker run --rm --init --pull=never -i --read-only --memory=1g --cpus=2
  --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=512m)

echo 'Preparing the pinned Codex CLI and published 0.4.12 and 0.4.31 archives in isolation'
timeout -k 10s 3m "${RUN[@]}" --mount "type=bind,source=$SCRATCH/tools,target=/tools" \
  -w /tools -e HOME=/tmp node:22-bookworm bash -seu <<'PREPARE'
[[ $(node -p process.arch) == arm64 ]]
npm install --ignore-scripts --include=optional --no-audit --no-fund --no-package-lock \
  --fetch-retries=1 --fetch-timeout=60000 @openai/codex@0.178.0-alpha.5
for version in 0.4.12 0.4.31; do
  release=pcp-codex-v$version
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 10 --max-time 45 --retry 1 -o "$release.tar.gz" \
    "https://github.com/ContextShare/contextshare/releases/download/$release/$release.tar.gz"
done
PREPARE

echo 'Checking fresh install, reinstall and marketplace upgrades with networking disabled'
timeout -k 10s 100s "${RUN[@]}" --network none -e GIT_COMMIT \
  --tmpfs /profiles:rw,nosuid,nodev,mode=1777,size=128m \
  --mount "type=bind,source=$SCRATCH/tools,target=/tools,readonly" \
  --mount "type=bind,source=$ROOT/reports/codex,target=/verified,readonly" \
  -w /tmp node:22-bookworm bash -seu <<'OFFLINE'
set -o pipefail
umask 077
export HOME=/profiles/home CODEX_HOME=/profiles/fresh PATH="/tools/node_modules/.bin:$PATH"
export PCP_AUTO_BIND=0 PCP_URL=http://127.0.0.1:1 PCP_INSTANCE_CONFIG=/tmp/missing-instance.json
mkdir "$HOME" "$CODEX_HOME"
codex --version </dev/null | grep -E '(^|[[:space:]])0\.178\.0-alpha\.5([[:space:]]|$)'
sha256sum --check - <<'CHECKSUMS'
b856720b79ffbb9c021a83b2b40dc257f2d059fd676038b00943853a7872e84f  /tools/pcp-codex-v0.4.12.tar.gz
212e88381a5094de2085807b16e7d5b0ed9addbaebda9b18e4e61ad0164b5218  /tools/pcp-codex-v0.4.31.tar.gz
CHECKSUMS
archives=(/verified/pcp-codex-v*.tar.gz)
[[ ${#archives[@]} == 1 && -f ${archives[0]} && ! -L ${archives[0]} ]]
archive=${archives[0]##*/}
[[ $archive =~ ^pcp-codex-v[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz$ ]]
(cd /verified && sha256sum "$archive" | cmp -s - SHA256SUMS)
candidate=/tmp/${archive%.tar.gz}
tar --no-same-owner -xzf "/verified/$archive"
node -e 'if (require(process.argv[1]).source_sha !== process.env.GIT_COMMIT) process.exit(1)' "$candidate/release.json"
test -s "$candidate/adapters/codex/skills/contextshare-approval/SKILL.md"
test -s "$candidate/adapters/codex/skills/contextshare-resume/SKILL.md"
test -s "$candidate/adapters/codex/bin/pcp-approval.mjs"

install_and_check() {
  local root=$1
  echo "Checking ${root##*/} in ${CODEX_HOME##*/}"
  node "$root/install.mjs" </dev/null >/dev/null
  codex plugin list -m personal-context-protocol --json </dev/null >/tmp/plugins.json
  codex plugin marketplace list --json </dev/null >/tmp/markets.json
  node - "$root" <<'CHECK'
const assert = require('node:assert/strict');
const root = process.argv[2], name = 'personal-context-protocol';
const {version} = require(root + '/release.json');
assert.equal(root, '/tmp/pcp-codex-v' + version);
const markets = require('/tmp/markets.json').marketplaces.filter(m => m.name === name);
assert.deepEqual(markets.map(m => m.root), [root]);
const plugins = require('/tmp/plugins.json').installed.filter(p => p.pluginId.endsWith('@' + name));
assert.equal(plugins.length, 1);
const [plugin] = plugins;
assert.equal(plugin.pluginId, (version === '0.4.12' ? 'pcp' : 'contextshare') + '@' + name);
if (version !== '0.4.12') {
  const fs = require('node:fs');
  assert.doesNotMatch(fs.readFileSync(process.env.CODEX_HOME + '/config.toml','utf8'), /\[plugins\."pcp@personal-context-protocol"\]/);
}
assert.equal(plugin.installed, true);
assert.equal(plugin.enabled, true);
assert.equal(plugin.version, version);
assert.equal(plugin.marketplaceSource.source, root);
assert.equal(plugin.source.path, root + '/adapters/codex');
CHECK
  [[ ! -e $PCP_INSTANCE_CONFIG ]]
}
check_upgrade() {
  local prior=/tmp/pcp-codex-v$1
  local -x HOME="$2" CODEX_HOME="$2/.codex"
  [[ $candidate != "$prior" ]]
  mkdir "$HOME" "$CODEX_HOME"
  tar --no-same-owner -xzf "/tools/${prior##*/}.tar.gz"
  install_and_check "$prior"
  install_and_check "$candidate"
}
check_upgrade 0.4.12 /profiles/upgrade
check_upgrade 0.4.31 "/profiles/owner's upgrade"
install_and_check "$candidate"
install_and_check "$candidate"
echo 'Codex CLI verified ContextShare after upgrades from 0.4.12 and 0.4.31, fresh install and reinstall.'
OFFLINE
