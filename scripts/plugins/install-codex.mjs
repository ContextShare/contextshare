#!/usr/bin/env node
import { readFile, lstat, readdir, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const root=fileURLToPath(new URL('.',import.meta.url));
const marketplace='personal-context-protocol';
const pluginId='contextshare@'+marketplace;
const codex=(...args)=>JSON.parse(execFileSync('codex',['plugin',...args,'--json'],{encoding:'utf8',timeout:60000,windowsHide:true}));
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
  const catalog=JSON.parse(await readFile(join(root,'.agents/plugins/marketplace.json')));
  if(plugin.name!=='contextshare'||plugin.version!==manifest.version||manifest.protocol!==1||
     catalog.name!==marketplace||catalog.plugins.length!==1||catalog.plugins[0].name!==plugin.name||
     catalog.plugins[0].source?.path!=='./adapters/codex'||catalog.plugins[0].source.source!=='local')throw Error('package identity mismatch');
  if(process.argv.includes('--verify-only')) {console.info(`Verified ContextShare for Codex ${manifest.version} from ${manifest.source_sha}`);process.exit(0);}
  const codexHome=process.env.CODEX_HOME||join(homedir(),'.codex');
  await mkdir(join(codexHome,'pcp-backups'),{recursive:true,mode:0o700});
  await copyFile(join(codexHome,'config.toml'),join(codexHome,'pcp-backups',`config-${Date.now()}.toml`)).catch(e=>{if(e.code!=='ENOENT')throw e;});
  const prior=codex('marketplace','list').marketplaces?.find(entry=>entry.name===marketplace);
  const previousSource=prior?.marketplaceSource?.source || prior?.root;
  const changing=prior && resolve(prior.root)!==resolve(root);
  if(changing) {
    if(!previousSource)throw Error('Cannot recover prior marketplace source');
    await writeFile(join(codexHome,'pcp-backups',`marketplace-${Date.now()}.json`),JSON.stringify(prior),{mode:0o600,flag:'wx'});
    codex('marketplace','remove',marketplace);
  }
  try {
    codex('marketplace','add',resolve(root));
    codex('add',pluginId);
    const installed=codex('list','-m',marketplace).installed.find(entry=>entry.pluginId===pluginId);
    if(!installed?.enabled || !installed.installed || installed.version!==manifest.version)throw Error('wrong installed version');
    // Removing a marketplace leaves its cached plugins enabled in Codex.
    // Retire only our old ID, after the replacement has been verified.
    if(prior)codex('remove','pcp@'+marketplace);
  } catch(error) {
    if(changing) {
      try {codex('marketplace','remove',marketplace);}catch{}
      codex('marketplace','add',previousSource,...(prior.marketplaceSource?.ref?['--ref',prior.marketplaceSource.ref]:[]));
    }
    throw error;
  }
  const {load}=await import('./adapters/codex/lib/instance.mjs');
  const cfg=await load().catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(cfg) {
    const {selectWatchTarget,ensureInstalledWatcher}=await import('./adapters/codex/lib/watch-target.mjs');
    const status=await selectWatchTarget(cfg,manifest.version,{
      marketplaceChanged:!!changing,
      onWait:()=>console.info('Waiting for the previous ContextShare watcher to exit. Restart Codex after the installation completes.'),
    });
    if(status!=='ready') {
      console.error(status==='pending'
        ? 'The previous ContextShare watcher has not confirmed shutdown. Wait for it to exit before restarting Codex. No process was stopped.'
        : 'Another installation changed the requested watcher version. Check the installed version before restarting Codex.');
      process.exitCode=1;
    } else {
      const watcher=await ensureInstalledWatcher(cfg,manifest.version);
      if(watcher==='running') console.info('Verified the ContextShare watcher is running.');
      else if(watcher==='inactive') console.info('Skipped watcher startup because no enabled device upload enrollment was found.');
      else {
        const reason=watcher==='superseded' ? 'the installation or enrollment changed' :
          watcher==='failed' ? 'the process exited before startup was confirmed' : 'no stable watcher lock was confirmed within 10 seconds';
        console.error('Live sync unconfirmed in the ContextShare installer because '+reason+'. Check the device enrollment and restart Codex.');
        process.exitCode=1;
      }
    }
  }
  const base = process.env.PCP_URL || process.env.PCP_BASE_URL || (await readFile(join(homedir(),'.config/pcp/codex.json'),'utf8').then(text=>JSON.parse(text).baseUrl).catch(()=>''));
  if (!cfg && process.env.PCP_AUTO_BIND !== '0' && (base || process.stdin.isTTY)) {
    execFileSync(process.execPath,[join(root,'adapters/codex/bin/pcp-instance.mjs'),'bind',...(base?['--base',base]:[])],{stdio:'inherit',timeout:660000});
  }
  if(!process.exitCode)console.info(`Installed ContextShare for Codex ${manifest.version}. Restart Codex and review the hooks in Settings > Hooks or /hooks. Existing enrollment and sync receipts are preserved.`);
} catch {
  console.error('Plugin installation or connection incomplete: local installer / package, Codex, or browser approval failed. Verify the release checksum and inspect the local Codex installation.');process.exitCode=1;
}
