#!/usr/bin/env node
import { readFile, lstat, readdir, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const root=fileURLToPath(new URL('.',import.meta.url));
try {
  const manifest=JSON.parse(await readFile(join(root,'release.json')));
  const actual=[];
  async function walk(dir) {for(const name of await readdir(dir)){const file=join(dir,name),info=await lstat(file);if(info.isSymbolicLink())throw Error('symlink');if(info.isDirectory())await walk(file);else actual.push(relative(root,file).split(sep).join('/'));}}
  await walk(root);
  if(actual.some(name=>name!=='release.json'&&!Object.hasOwn(manifest.files,name)))throw Error('unlisted file');
  for(const [name,hash] of Object.entries(manifest.files)) {
    if(name.startsWith('/')||name.includes('\\')||name.includes(':')||name.split('/').includes('..'))throw Error('unsafe path');
    if(createHash('sha256').update(await readFile(join(root,name))).digest('hex')!==hash)throw Error('checksum mismatch');
  }
  const plugin=JSON.parse(await readFile(join(root,'adapters/codex/.codex-plugin/plugin.json')));
  if(plugin.version!==manifest.version||manifest.protocol!==1)throw Error('version mismatch');
  if(process.argv.includes('--verify-only')) {console.info(`Verified Codex plugin ${manifest.version}; source ${manifest.source_sha}`);process.exit(0);}
  const codexHome=process.env.CODEX_HOME||join(homedir(),'.codex');
  await mkdir(join(codexHome,'pcp-backups'),{recursive:true,mode:0o700});
  await copyFile(join(codexHome,'config.toml'),join(codexHome,'pcp-backups',`config-${Date.now()}.toml`)).catch(e=>{if(e.code!=='ENOENT')throw e;});
  const listed=JSON.parse(execFileSync('codex',['plugin','marketplace','list','--json'],{encoding:'utf8',timeout:60000}));
  const prior=listed.marketplaces?.find(entry=>entry.name==='personal-context-protocol');
  const previousSource=prior?.marketplaceSource?.source || prior?.root;
  const changing=prior && resolve(prior.root)!==resolve(root);
  if(changing) {
    if(!previousSource)throw Error('Cannot recover prior marketplace source');
    await writeFile(join(codexHome,'pcp-backups',`marketplace-${Date.now()}.json`),JSON.stringify(prior),{mode:0o600,flag:'wx'});
    execFileSync('codex',['plugin','marketplace','remove','personal-context-protocol','--json'],{stdio:'inherit',timeout:60000});
  }
  try {
    execFileSync('codex',['plugin','marketplace','add',resolve(root),'--json'],{stdio:'inherit',timeout:60000});
    execFileSync('codex',['plugin','add','pcp@personal-context-protocol','--json'],{stdio:'inherit',timeout:60000});
  } catch(error) {
    if(changing) {
      try {execFileSync('codex',['plugin','marketplace','remove','personal-context-protocol','--json'],{stdio:'pipe',timeout:60000});}catch{}
      execFileSync('codex',['plugin','marketplace','add',previousSource,...(prior.marketplaceSource?.ref?['--ref',prior.marketplaceSource.ref]:[]),'--json'],{stdio:'inherit',timeout:60000});
    }
    throw error;
  }
  const {load}=await import('./adapters/codex/lib/instance.mjs');
  const cfg=await load().catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(cfg) {
    const {selectWatchTarget}=await import('./adapters/codex/lib/watch-target.mjs');
    const status=await selectWatchTarget(cfg,manifest.version,{
      marketplaceChanged:!!changing,
      onWait:()=>console.info('Waiting for the previous PCP watcher to exit. Restart Codex after the installation completes.'),
    });
    if(status!=='ready') {
      console.error(status==='pending'
        ? 'The previous PCP watcher has not confirmed shutdown. Wait for it to exit before restarting Codex. No process was stopped.'
        : 'Another installation changed the requested watcher version. Check the installed version before restarting Codex.');
      process.exitCode=1;
    }
  }
  const base = process.env.PCP_URL || process.env.PCP_BASE_URL || (await readFile(join(homedir(),'.config/pcp/codex.json'),'utf8').then(text=>JSON.parse(text).baseUrl).catch(()=>''));
  if (!cfg && process.env.PCP_AUTO_BIND !== '0' && (base || process.stdin.isTTY)) {
    execFileSync(process.execPath,[join(root,'adapters/codex/bin/pcp-instance.mjs'),'bind',...(base?['--base',base]:[])],{stdio:'inherit',timeout:660000});
  }
  if(!process.exitCode)console.info(`Installed Codex plugin ${manifest.version}. Restart Codex so its hooks load this version. Existing enrollment and sync receipts are preserved.`);
} catch {
  console.error('Plugin installation or connection incomplete: local installer / package, Codex, or browser approval failed. Verify the release checksum and inspect the local Codex installation.');process.exitCode=1;
}
