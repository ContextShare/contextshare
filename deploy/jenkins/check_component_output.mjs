import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const { mode, manifest } = JSON.parse(readFileSync('components.json'));
const published = mode === 'published';
assert.equal(mode, process.argv[2]);
const contract = JSON.parse(readFileSync('deploy/component-files.json', 'utf8'));
assert.deepEqual(Object.keys(manifest).sort(), published ? Object.keys(contract).sort() : []);
const routes = JSON.parse(readFileSync('.next/server/app-paths-manifest.json'));
const expected = Object.values(contract).flatMap(c => c.host)
  .filter(file => /^src\/app\/.+\/(?:route|page)\.tsx?$/.test(file))
  .map(file => file.slice('src/app'.length).replace(/\.tsx?$/, ''));
for (const path of expected) assert.equal(Object.hasOwn(routes, path), published, path);
for (const path of ['/dashboard/page', '/api/v1/plugin/sync/route', '/api/v1/search/route',
  '/settings/web-plugins/page', '/api/v1/web-plugins/route', '/api/v1/web-plugins/pair/route',
  '/api/v1/web-plugins/confirm/route', '/api/v1/web-plugins/poll/route', '/api/v1/web-plugins/disconnect/route',
  '/contextshare-chatgpt.user.js/route', '/api/v1/chatgpt-import/route', '/api/v1/agent/chatgpt/route']) assert.ok(routes[path]);
if (!published) {
  for (const path of Object.keys(routes)) {
    assert.doesNotMatch(path, /^\/(?:approvals|artifacts|rules|search|stats)\//);
    assert.doesNotMatch(path, /^\/api\/v1\/(?:.*\/)?(?:approvals|artifacts|rules|stats|task-bridges|session-stats)\//);
    assert.doesNotMatch(path, /^\/api\/v1\/search\/(?!quick\/route$|route$)/);
  }
}
const optional = ['Approve all recommended', 'Task attachments', 'View task rules', 'Event inspector',
  '/api/v1/search/status', '/api/v1/approvals', '/api/v1/artifacts', '/api/v1/rules', '/api/v1/stats'];
const found = new Set();
function inspect(dir) {
  for (const file of readdirSync(dir, {withFileTypes: true})) {
    const name = join(dir, file.name);
    if (file.isDirectory()) inspect(name);
    else if (file.name.endsWith('.js')) {
      const code = readFileSync(name, 'utf8');
      for (const marker of optional) if (code.includes(marker)) found.add(marker);
    }
  }
}
inspect('.next/static');
inspect('.next/server');
assert.deepEqual([...found].sort(), published ? optional.sort() : []);
for (const name of Object.keys(contract)) assert.ok(!existsSync('node_modules/@contextshare/' + name));
for (const path of ['search/indexer.js', 'search/client.js', 'scripts/import-rules.mjs',
  'scripts/import-rule-drafts.mjs', 'src/lib/rules/guard.mjs', 'src/lib/repository-path.mjs']) {
  assert.equal(existsSync(path), published, path);
}
console.log('Verified', mode, 'runtime and compiled client/server code against', expected.length, 'optional routes.');
