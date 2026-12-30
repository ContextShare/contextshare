/** Shared by the browser, server and Node 18 import planner. Keep free of Node imports. */
export const DEVICE_KINDS = /** @type {const} */ (['openclaw-container', 'linux', 'linux-remote', 'windows', 'macos']);

/**
 * `D:\x\` and `d:/x` compare equal; trailing separators are dropped.
 * @param {string} directory
 * @returns {string}
 */
export function normalizeDirectory(directory) {
  const unified = String(directory || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
    .replace(/([^/])\/{2,}/g, '$1/');
  return unified.replace(/^([a-z]):\//, (_m, drive) => `${drive.toUpperCase()}:/`);
}

/** @param {string} directory @returns {boolean} */
export function isAbsoluteDirectory(directory) {
  return /^\//.test(directory) || /^[A-Za-z]:\//.test(directory);
}

/** @param {string} directory @returns {string} */
export function directoryBasename(directory) {
  const cleaned = normalizeDirectory(directory);
  const index = cleaned.lastIndexOf('/');
  return index < 0 ? cleaned : cleaned.slice(index + 1);
}

/**
 * Reduce a git remote URL to `host/owner/repo`; '' when it is not one.
 * @param {string} remote
 * @returns {string}
 */
export function normalizeRemote(remote) {
  const value = String(remote || '').trim();
  if (!value || /[\\\s\u0000-\u001f\u007f]/.test(value) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value)) return '';
  /** @param {string} host @param {string} name */
  const parts = (host, name) => {
    const pathname = name.replace(/^\/+/, '').replace(/\.git\/?$/, '').replace(/\/+$/, '');
    // Stored values also appear in copyable clone commands. Never preserve
    // credentials, URL parameters or shell metacharacters in these fields.
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) ||
        !pathname.split('/').every(segment => /^[a-z0-9_+.-]+$/i.test(segment) && !/^\.{1,2}$/.test(segment))) return '';
    return `${host.toLowerCase()}/${pathname}`;
  };
  // Already normalized (`github.com/owner/repo`).
  if (/^[A-Za-z0-9.-]+(:\d+)?\/[^\s]+$/.test(value) && !value.includes('://') && !value.includes('@')) {
    const [host, ...rest] = value.split('/');
    return parts(host.replace(/:\d+$/, ''), rest.join('/'));
  }
  try {
    const parsed = new URL(value);
    if (!['ssh:', 'http:', 'https:', 'git:'].includes(parsed.protocol)) return '';
    return parts(parsed.hostname, parsed.pathname);
  } catch {
    // `git@host:owner/repo.git` is not a URL but is the common SSH form.
    const scp = value.match(/^([^@/:]+@)?([^/:]+):(.+)$/);
    return scp ? parts(scp[2], scp[3]) : '';
  }
}

/** @param {string} remote @returns {string} */
export function remoteCanonicalKey(remote) {
  const normalized = normalizeRemote(remote);
  return normalized ? `git:${normalized.toLowerCase()}` : '';
}

/** @param {string} name @returns {string} */
export function nameCanonicalKey(name) {
  const cleaned = String(name || '').trim().toLowerCase();
  return cleaned ? `name:${cleaned}` : '';
}

/**
 * Directories that are not real workspaces: the session-manager's per-project
 * placeholder worktrees (which let OpenCode list other machines' sessions)
 * and Codex's throwaway per-task worktrees.
 * @param {string} directory
 * @returns {boolean}
 */
export function isEphemeralDirectory(directory) {
  const d = normalizeDirectory(directory);
  return /\/\.local\/share\/opencode\/session-manager\/projects\//.test(d) || /\/\.codex\/worktrees\//.test(d);
}

/**
 * Device kind from the plugin's device id prefix (`win-`, `mac-`, `linux-`).
 * @param {string} deviceId
 * @param {string | null} [hostDeviceId]
 * @returns {(typeof DEVICE_KINDS)[number]}
 */
export function deviceKindFromId(deviceId, hostDeviceId) {
  if (deviceId.startsWith('openclaw')) return 'openclaw-container';
  if (deviceId.startsWith('win-')) return 'windows';
  if (deviceId.startsWith('mac-') || deviceId.startsWith('darwin-')) return 'macos';
  return hostDeviceId && deviceId === hostDeviceId ? 'linux' : 'linux-remote';
}
