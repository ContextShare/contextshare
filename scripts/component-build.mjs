// Runs exclusively in the disposable Docker build layer, never in a checkout.
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const mode = process.argv[2];
const directory = '.pcp-components';
const manifest = mode === 'published' ? JSON.parse(readFileSync(directory + '/components.json')) : {};
const lib = 'src/lib/';
if (mode === 'published') {
  for (const name of ['contextapproval', 'contextartifacts', 'contextsearch', 'contextrules', 'contextstats']) {
    const pin = manifest[name];
    const component = name.slice(7);
    const vendored = ['stats', 'rules'].includes(component);
    for (const [file, sha] of Object.entries(pin.sha256)) {
      const src = directory + '/' + name + '/' + file;
      if (createHash('sha256').update(readFileSync(src)).digest('hex') !== sha) throw Error('Package checksum mismatch');
      copyFileSync(src, lib + (vendored ? component + '/' + file : name + '.mjs'));
    }
    if (vendored) writeFileSync(lib + component + '/source.json', JSON.stringify(pin));
  }
  rmSync(directory, {recursive:true});
} else if (mode === 'standalone') {
  // Keep only typed import boundaries for disabled Next routes.
  for (const [file, names] of Object.entries({
    'stats/activity': ['buildActivity','inRange','coverageMs'],
    'stats/branches': ['layoutBranches'], 'stats/timeline': ['buildTimeline'],
    'rules/index': ['previewRules'],
  })) {
    writeFileSync(lib + file + '.mjs', names.map(name =>
      'export function ' + name + '() { throw Error("Optional component is unavailable") }').join('\n'));
  }
  for (const file of ['stats/forest.mjs','stats/source.json','rules/inputs.mjs','rules/selection.mjs','rules/source.json'])
    rmSync(lib + file);
  writeFileSync(lib + 'component-mode.ts', 'export const standalone = true;\n');
} else if (mode !== 'bundled') throw Error('Unknown component build mode');
writeFileSync('components.json', JSON.stringify({mode, manifest}));
