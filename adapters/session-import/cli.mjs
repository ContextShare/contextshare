/** Common CLI, local discovery and scoped manager access for both session tools. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSharedFolder, readOpencodeDb, dedupe } from './lib.mjs';

export function parseArgs(argv, action) {
  const importing = action === 'upload';
  const opts = { shared: [], json: false, [action]: false, ...(importing ? { limit: Infinity } : { allProjects: false }) };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--shared') opts.shared.push(next());
    else if (arg === '--opencode-db') opts.opencodeDb = next();
    else if (arg === '--device-file') opts.deviceFile = next();
    else if (arg === '--base-url') opts.baseUrl = next().replace(/\/+$/, '');
    else if (arg === '--token-file') opts.tokenFile = next();
    else if (arg === '--json') opts.json = true;
    else if (arg === `--${action}`) opts[action] = true;
    else if (arg === '--dry-run') opts[action] = false;
    else if (importing && arg === '--limit') opts.limit = Number(next());
    else if (!importing && arg === '--aliases') opts.aliases = next();
    else if (!importing && arg === '--openclaw-git') opts.openclawGit = next();
    else if (!importing && arg === '--pcp-sessions') opts.pcpSessions = next();
    else if (!importing && arg === '--plan-out') opts.planOut = next();
    else if (!importing && arg === '--all-projects') opts.allProjects = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (opts[action] && (!opts.baseUrl || !opts.tokenFile)) throw new Error(`--${action} needs --base-url and --token-file`);
  return opts;
}

function localDevice(file) {
  const candidates = [file, path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode', 'device.json')].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const id = JSON.parse(fs.readFileSync(candidate, 'utf8')).id;
      if (typeof id === 'string' && id) return id;
    } catch {
      // try the next location
    }
  }
  return null;
}

export function readSources(opts) {
  const device = localDevice(opts.deviceFile);
  const candidates = [];
  let unreadable = 0;
  for (const dir of opts.shared) {
    for (const session of readSharedFolder(dir, () => unreadable++)) candidates.push(session);
  }
  if (opts.opencodeDb) candidates.push(...readOpencodeDb(opts.opencodeDb, device));
  const counts = { revisions_read: candidates.length, unreadable_files: unreadable };
  return { device, counts, sessions: dedupe(candidates) };
}

export function managerClient(opts) {
  const token = opts.tokenFile ? fs.readFileSync(opts.tokenFile, 'utf8').trim() : null;
  async function call(method, route, body) {
    const res = await fetch(`${opts.baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text.slice(0, 200) };
    }
    if (!res.ok) throw new Error(`PCP ${method} ${route.split('?')[0].split('/').slice(0, 4).join('/')} failed (${res.status}): ${parsed?.error ?? ''}`);
    return parsed;
  }
  const lookup = (key) => call('GET', `/manager/sessions/by-key/${encodeURIComponent(key)}`);
  return { hasToken: Boolean(token), call, lookup };
}
