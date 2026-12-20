import { readFile, writeFile, mkdir, rename, open, unlink, stat, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const VERSION = '0.4.27';
export const CAPABILITIES = ['settings.pull.v1', 'session.merge.v1', 'sync.receipt.v1', 'diagnostics.codes.v1'];
export const defaultConfig = process.env.PCP_INSTANCE_CONFIG || join(homedir(), '.config/pcp/instance.json');
export async function atomic(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}`;
  await writeFile(temporary, value, { mode: 0o600, flag: 'wx' });
  try { await rename(temporary, file); } finally { await unlink(temporary).catch(() => {}); }
}
export async function json(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e; }
}
export function origin(value) {
  const u = new URL(value);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw Error('INVALID_ORIGIN');
  return u.origin;
}
export async function load(file = defaultConfig) {
  const cfg = await json(file);
  origin(cfg.baseUrl);
  if (!/^pcpi_[a-f0-9]{64}$/.test(cfg.token)) throw Error('INSTANCE_CREDENTIAL_REJECTED');
  if (process.platform !== 'win32' && ((await stat(file)).mode & 0o077)) throw Error('CREDENTIAL_FILE_NOT_PRIVATE');
  return { ...cfg, configFile: file, codexHome: cfg.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex'),
    stateDir: cfg.stateDir || join(homedir(), '.local/state/pcp/codex-instance') };
}
export async function call(cfg, route, body, request = fetch, timeout = 30_000) {
  const response = await request(`${origin(cfg.baseUrl)}/api/v1/plugin/${route}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(`HTTP_${response.status}`); error.status = response.status; error.code = typeof body.code === 'string' ? body.code : undefined; throw error;
  }
  return response.json();
}
export async function publicCall(baseUrl, route, body, request = fetch) {
  const response = await request(`${origin(baseUrl)}/api/v1/plugin/${route}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) { const error = new Error(`HTTP_${response.status}`); error.status = response.status; throw error; }
  return response.json();
}
export async function locked(file, operation) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // On Windows an exclusive create can follow a dangling link and
  // create its target. Treat the link as contention before opening it.
  if (process.platform === 'win32') {
    try { if ((await lstat(file)).isSymbolicLink()) return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let handle;
  try { handle = await open(file, 'wx', 0o600); }
  catch (e) {
    // Windows can report a pending delete as EPERM during a prompt/watcher
    // handoff. Retry only when the prior lock is gone, never on an ACL error.
    if (process.platform === 'win32' && e.code === 'EPERM') {
      try { await stat(file); }
      catch (error) { if (error.code === 'ENOENT') return; }
    }
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(await readFile(file, 'utf8').catch(() => ''));
    // Empty lock may be a writer between create and write. Never steal it immediately.
    if (!pid) {
      // The owner can release between EEXIST and inspection. Let the caller's
      // normal contention retry acquire the next lock.
      let info;
      try { info = await stat(file); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      if (Date.now() - info.mtimeMs < 60000) return;
    } else {
      try { process.kill(pid, 0); return; } catch (error) { if (error.code !== 'ESRCH') return; }
    }
    await unlink(file).catch(() => {}); return locked(file, operation);
  }
  try { await handle.writeFile(String(process.pid)); return await operation(); }
  finally { await handle.close(); await unlink(file).catch(() => {}); }
}
export async function diagnostic(cfg, code, sessionId) {
  return locked(join(cfg.stateDir, 'diagnostics.lock'), async () => {
    const file = join(cfg.stateDir, 'diagnostics.json'); const rows = await json(file, []);
    rows.push({ code, at: new Date().toISOString(), ...(sessionId ? { session_id: sessionId } : {}) });
    await atomic(file, JSON.stringify(rows.slice(-50)));
    const issueFile = join(cfg.stateDir, 'issues.json'), issues = await json(issueFile, {});
    const key = sessionId || 'config';
    if (['SYNC_FAILED','SOURCE_CHANGED','CONFIG_FAILED','HANDOFF_UNVERIFIED'].includes(code)) issues[key] = rows.at(-1);
    if (['SYNC_CONFIRMED','CONFIG_APPLIED'].includes(code)) delete issues[key];
    await atomic(issueFile, JSON.stringify(issues));
  });
}

export async function observations(cfg) {
  const active = Object.values(await json(join(cfg.stateDir, 'issues.json'), {}));
  const recent = await json(join(cfg.stateDir, 'diagnostics.json'), []);
  return { sync_pending: active.filter(x => x.session_id).length,
    diagnostics: [...recent.slice(-Math.max(0, 50 - active.length)), ...active].slice(-50) };
}

// Treat the transcript as untrusted text even when its source was verified.
// Retain line breaks and tabs without interpreting terminal control sequences.
export function printTranscript(transcript) {
  if (typeof transcript !== 'string' || !transcript) throw Error('HANDOFF_UNVERIFIED');
  process.stdout.write(transcript.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''));
}
