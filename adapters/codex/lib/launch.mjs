import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { load } from './instance.mjs';
const exec=promisify(execFile);

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyPattern = /^[a-f0-9]{64}$/;

// Match the server's lexical workspace paths without opening the checkout or
// resolving symlinks. Never use the watcher's own working directory as a hint.
function workspacePath(cwd) {
  if (typeof cwd!=='string' || cwd.length>1024 || cwd!==cwd.trim() ||
      /[\u0000-\u001f\u007f]/.test(cwd) || /^\\(?!\\)/.test(cwd)) return;
  let path=cwd.replaceAll('\\','/');
  if (/^\/\/\?\/unc\//i.test(path)) path='//'+path.slice(8);
  else if (/^\/\/\?\/[a-z]:\//i.test(path)) path=path.slice(4);
  if (path==='/' || /^[a-z]:\/$/i.test(path)) return path.toLowerCase();
  path=path.replace(/([^/])\/{2,}/g,'$1/').replace(/\/+$/,'');
  const drive=/^[a-z]:\//i.test(path), unc=path.startsWith('//');
  if (unc && !/^\/\/[^/]+\/[^/]+/.test(path)) return;
  if (drive || unc) {
    if (/["<>|?*:]/.test(drive ? path.slice(2) : path) || /[. ](?:\/|$)/.test(path)) return;
    path=path.toLowerCase();
  } else if (!/^\/[^/]/.test(path)) return;
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(path) ||
      /\/\.codex\/(?:worktrees|scratch|scratchpads?|tmp)(?:\/|$)/i.test(path) ||
      /\/Documents\/Codex\/\d{4}-\d{2}-\d{2}(?:\/|$)/i.test(path) ||
      /\/\.local\/share\/opencode\/session-manager\/projects(?:\/|$)/i.test(path)) return;
  return path;
}

// An advertised empty set and a missing capability mean different things.
// settings.json is atomically replaced on every successful watcher check-in,
// even if the user's configuration revision has not changed.
async function currentRoots(cfg) {
  const file=await open(join(cfg.stateDir,'settings.json'),'r');
  try {
    const {mtimeMs}=await file.stat();
    const settings=JSON.parse(await file.readFile('utf8'));
    const roots=settings?.workspace_roots;
    if (typeof cfg.instanceId!=='string' || !/^[\w.-]{1,128}$/.test(cfg.instanceId) ||
        typeof cfg.deviceId!=='string' || !/^[\w.-]{1,80}$/.test(cfg.deviceId) || settings?.instance_id!==cfg.instanceId ||
        settings.device_id!==cfg.deviceId || settings.config?.sync_enabled!==true ||
        !['plugin','helper'].includes(settings.client_type) || settings.purpose!=='upload' || settings.session_id!=null ||
        roots?.version!==1 || !Array.isArray(roots.keys) ||
        !roots.keys.every(key=>typeof key==='string' && keyPattern.test(key))) return;
    const interval=settings.config.poll_seconds ?? 30;
    if (!Number.isInteger(interval) || interval<30 || interval>300) return;
    const now=Date.now(), lifetime=(2*interval+30)*1000;
    if (mtimeMs>now+1000 || now-mtimeMs>lifetime ||
        (settings.credential_expires_at!=null && !(Date.parse(settings.credential_expires_at)>now))) return;
    if (cfg.configFile) {
      const active=await load(cfg.configFile);
      if (active.baseUrl!==cfg.baseUrl || active.token!==cfg.token || active.stateDir!==cfg.stateDir ||
          active.codexHome!==cfg.codexHome) return;
    }
    const allowed=new Set(roots.keys);
    return {allowed,lifetime,scope:digest([cfg.baseUrl,cfg.instanceId,cfg.deviceId,[...allowed].sort()])};
  } finally { await file.close(); }
}

// Read only volume metadata before applying the full-drive fallback.
// A mapped share can have a drive letter or an ordinary POSIX mount path.
export async function localDrive(path,platform=process.platform,run=exec,read=readFile) {
  try {
    if (platform==='win32') {
      if (!/^[a-z]:\//i.test(path)) return false;
      // Only the validated drive letter enters the query, never a user path.
      const shell=join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const {stdout}=await run(shell,['-NoProfile','-NonInteractive','-Command',
        "[System.IO.DriveInfo]::new('"+path[0]+"').DriveType.ToString()"],{timeout:1500,windowsHide:true,maxBuffer:1024});
      return /^(?:Fixed|Removable|CDRom|Ram)$/.test(stdout.trim());
    }
    if (!/^\/(?!\/)/.test(path)) return false;
    const mounts=[];
    if (platform==='linux') {
      const table=await read('/proc/self/mountinfo','utf8');
      for (const line of table.split('\n')) {
        const [left,right]=line.split(' - ');
        if (!right) continue;
        const root=left.split(' ')[4]?.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
        const fs=right.split(' ')[0];
        // Unrecognized filesystem types fail closed, including network FUSE mounts.
        const local=/^(?:ext[234]|xfs|btrfs|zfs|overlay|tmpfs|ramfs|squashfs|ntfs3?|vfat|exfat|f2fs|bcachefs|hfsplus|iso9660|udf|fuseblk)$/.test(fs);
        if (root) mounts.push({root,local});
      }
    } else if (platform==='darwin') {
      const {stdout}=await run('/sbin/mount',[],{timeout:1000,maxBuffer:1024*1024});
      for (const line of stdout.split('\n')) {
        const match=/ on (\/.*) \((.+)\)$/.exec(line);
        if (match) mounts.push({root:match[1],local:match[2].split(', ').includes('local')});
      }
    }
    const volume=mounts.filter(({root})=>root==='/' || path===root || path.startsWith(root+'/'))
      .sort((a,b)=>b.root.length-a.root.length)[0];
    return volume?.local===true;
  } catch { return false; }
}

// Only retain the intersection for a delayed task title. The local scope
// digest invalidates even an empty intersection after a catalog change.
export async function workspaceEvidence(cfg,cwd,local=localDrive) {
  const path=workspacePath(cwd);
  if (!path) return;
  const roots=await currentRoots(cfg).catch(()=>undefined);
  if (!roots) return;
  const disk=digest([cfg.instanceId,'<local-disk>']);
  if ((path==='/' || /^[a-z]:\/$/.test(path)) && !roots.allowed.has(disk)) return;
  const minimum=path.startsWith('//') ? path.indexOf('/',2)+1 : path[1]===':' ? 3 : 1;
  const keys=[];
  for (let end=path.length; end>minimum && keys.length<64; end=path.lastIndexOf('/',end-1)) {
    const key=digest([cfg.instanceId,path.slice(0,end)]);
    if (roots.allowed.has(key)) keys.push(key);
  }
  if (!keys.length && !path.startsWith('//') && roots.allowed.has(disk) && await local(path)) keys.push(disk);
  return {scope:roots.scope,at:Date.now(),keys};
}

export async function workspaceKeys(cfg,evidence) {
  if (!evidence || !Array.isArray(evidence.keys) || evidence.keys.length>64 ||
      !Number.isSafeInteger(evidence.at)) return;
  const roots=await currentRoots(cfg).catch(()=>undefined);
  const age=Date.now()-evidence.at;
  if (!roots || roots.scope!==evidence.scope || age<0 || age>roots.lifetime ||
      !evidence.keys.every(key=>roots.allowed.has(key))) return;
  return evidence.keys;
}

export async function repositoryKey(cwd,git=exec){
  if(!cwd)return;
  try {
    const {stdout}=await git('git',['-C',cwd,'config','--get','remote.origin.url'],{timeout:1500,maxBuffer:4096});
    const raw=stdout.trim();
    const url=new URL(raw.includes('://')?raw:raw.replace(/^(?:[^@/]+@)?([\w.-]+):/,'ssh://$1/'));
    if(!['ssh:','https:','http:','git:'].includes(url.protocol))return;
    const key=`git:${url.hostname}${url.pathname.replace(/\/?$/,'').replace(/\.git$/i,'')}`.toLowerCase();
    if(key.length<=300 && /^git:[a-z0-9.-]+(?:\/[a-z0-9._-]+)+$/.test(key))return key;
  }catch{/* A local folder need not have a Git origin. */}
}
