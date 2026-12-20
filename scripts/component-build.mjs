// Run only in a clean build directory. A source checkout is standalone.
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const mode = process.argv[2] ?? 'standalone';
const directory = '.pcp-components';
const contract = JSON.parse(readFileSync('deploy/component-files.json', 'utf8'));
const manifest = mode === 'published' ? JSON.parse(readFileSync(directory + '/components.json', 'utf8')) : {};
const runtime = '.pcp-runtime';
const plan = new Map();

assert.ok(mode === 'standalone' || mode === 'published', 'Unknown ContextShare build mode');
assert.ok(!existsSync(runtime) && !existsSync('src/extensions/installed.ts'), 'A clean build directory is required');

function regular(path) {
  let parent = '';
  for (const part of path.split('/')) {
    if (part !== directory) assert.match(part, /^[a-zA-Z0-9_\[\]-][a-zA-Z0-9_\[\].-]*$/);
    parent = parent ? parent + '/' + part : part;
    const stat = lstatSync(parent);
    assert.ok(parent === path ? stat.isFile() : stat.isDirectory(), 'Component source cannot be a link');
  }
  return readFileSync(path);
}

function install(path, bytes) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, bytes, {flag: 'wx'});
}

// The core checkout owns every allowed destination. A publication can supply
// file contents but cannot select its mount point, add routes or overwrite core.
for (const [id, entry] of Object.entries(contract)) {
  const sources = {...entry.library, ...Object.fromEntries(entry.host.map(file => ['host/' + file, file]))};
  for (const file of Object.values(sources)) {
    assert.ok(!existsSync(file) && !plan.has(file), 'Component path overlaps core or another package at ' + file);
    plan.set(file, null);
  }
  if (mode === 'standalone') continue;
  const pin = manifest[id];
  assert.equal(pin?.repository, 'https://github.com/ContextShare/' + id);
  assert.equal(pin.contract, entry.contract);
  assert.equal(pin.integration, 'contextshare.host.v1');
  assert.match(pin.commit, /^[a-f0-9]{40}$/);
  assert.deepEqual(Object.keys(pin.sha256).sort(), Object.keys(sources).sort());
  for (const [source, file] of Object.entries(sources)) {
    const bytes = regular(directory + '/' + id + '/' + source);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256[source], id + '/' + source);
    plan.set(file, bytes);
  }
}
mkdirSync(runtime);
if (mode === 'published') {
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(contract).sort());
  for (const [file, bytes] of plan) install(file, bytes);
  install('src/extensions/installed.ts', 'export const standalone = false;\n');
  for (const file of [...plan.keys(), 'src/lib/repository-path.mjs']) {
    if (/^(search\/|scripts\/import-rule|src\/lib\/(rules\/guard|repository-path)\.mjs$)/.test(file)) {
      install(runtime + '/' + file, regular(file));
    }
  }
}
install('components.json', JSON.stringify({mode, manifest}));
console.log('Built ContextShare', mode, 'with', Object.keys(manifest).length, 'verified components');
