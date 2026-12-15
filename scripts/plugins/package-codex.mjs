import { cp, mkdir, readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { VERSION, CAPABILITIES } from '../../adapters/codex/lib/instance.mjs';
const root=resolve(process.argv[2] || 'dist/plugins');
const name=`pcp-codex-v${VERSION}`, target=join(root,name);
await mkdir(target,{recursive:true});
await cp('adapters/codex',join(target,'adapters/codex'),{recursive:true});
await mkdir(join(target,'.agents/plugins'),{recursive:true});
await cp('.agents/plugins/marketplace.json',join(target,'.agents/plugins/marketplace.json'));
await cp('scripts/plugins/install-codex.mjs',join(target,'install.mjs'));
const files={};
async function walk(dir) {
  for(const name of (await readdir(dir)).sort()) {
    if(dir===target && name==='release.json')continue;
    const file=join(dir,name), info=await lstat(file);
    if(info.isSymbolicLink())throw Error('Cannot package plugin: release / file scan - symbolic links are forbidden');
    if(info.isDirectory())await walk(file);
    else files[relative(target,file).split(sep).join('/')]=createHash('sha256').update(await readFile(file)).digest('hex');
  }
}
await walk(target);
const manifest={version:VERSION,protocol:1,capabilities:CAPABILITIES,source_sha:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),files};
const plugin=JSON.parse(await readFile(join(target,'adapters/codex/.codex-plugin/plugin.json')));
if(plugin.version!==VERSION)throw Error('Cannot package plugin: release / version check - plugin manifest differs');
await writeFile(join(target,'release.json'),JSON.stringify(manifest,null,2)+'\n');
// Jenkins and the tag publisher must produce identical bytes for the same
// commit. The Windows validation job uses bsdtar and never publishes its copy.
const gnuTar = execFileSync('tar',['--version'],{encoding:'utf8'}).includes('GNU tar');
const options = [];
if (gnuTar) {
  const timestamp = execFileSync('git',['show','-s','--format=%ct',manifest.source_sha],{encoding:'utf8'}).trim();
  if (!/^\d+$/.test(timestamp)) throw Error('Cannot package plugin: release / missing source timestamp');
  options.push('--format=gnu','--sort=name','--mtime=@'+timestamp,'--numeric-owner',
    '--owner=0','--group=0','--mode=u=rwX,go=rX');
}
execFileSync('tar',[...options,'-czf',join(root,`${name}.tar.gz`),'-C',root,name]);
await writeFile(join(root,'SHA256SUMS'),`${createHash('sha256').update(await readFile(join(root,`${name}.tar.gz`))).digest('hex')}  ${name}.tar.gz\n`);
console.info(`Packaged ${name} at ${root}; source ${manifest.source_sha}`);
