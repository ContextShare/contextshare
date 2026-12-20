/**
 * Cross-machine project identity, matching the OpenCode session-manager
 * plugin (`opencode/lib/project-identity.ts` in Trance-0/AGENTS.md) so a PCP
 * project has a stable key even as its directory and remote lists change:
 *
 *   1. A git remote, normalized to `host/owner/repo` exactly like the plugin's
 *      `remoteKey` (scheme, credentials, `.git` and trailing slashes dropped,
 *      host lower-cased). Canonical key `git:<remote, lower-cased>`, so two
 *      machines that cloned the same repository share one project whatever
 *      directory they used.
 *   2. Otherwise the directory basename, lower-cased: `name:<basename>`
 *      (the plugin's `idForName`). Different names for one project are tied
 *      together by the explicit `project_aliases` table, never by guessing.
 *
 * Pure: no I/O, safe for the browser, the server and tests.
 */

export const DEVICE_KINDS = ['openclaw-container', 'linux', 'linux-remote', 'windows', 'macos'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const MAX_REMOTES = 20;
export const MAX_DEFINITION_REMOTES = 200;
/** `git:<remote>` or `name:<basename>`; a directory name may contain inner spaces. */
export const CANONICAL_KEY_PATTERN = /^(git|name):(?=\S)[^\u0000-\u001f\u007f]{1,300}(?<=\S)$/;

/** `D:\x\` and `d:/x` compare equal; trailing separators are dropped. */
export function normalizeDirectory(directory: string): string {
  const unified = String(directory || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
    .replace(/([^/])\/{2,}/g, '$1/');
  return unified.replace(/^([a-z]):\//, (_m, drive: string) => `${drive.toUpperCase()}:/`);
}

export function isAbsoluteDirectory(directory: string): boolean {
  return /^\//.test(directory) || /^[A-Za-z]:\//.test(directory);
}

export function directoryBasename(directory: string): string {
  const cleaned = normalizeDirectory(directory);
  const index = cleaned.lastIndexOf('/');
  return index < 0 ? cleaned : cleaned.slice(index + 1);
}

/** Reduce a git remote URL to `host/owner/repo`; '' when it is not one. */
export function normalizeRemote(remote: string): string {
  const value = String(remote || '').trim();
  if (!value || /[\\\s\u0000-\u001f\u007f]/.test(value) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value)) return '';
  const parts = (host: string, name: string) => {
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

export function remoteCanonicalKey(remote: string): string {
  const normalized = normalizeRemote(remote);
  return normalized ? `git:${normalized.toLowerCase()}` : '';
}

export function nameCanonicalKey(name: string): string {
  const cleaned = String(name || '').trim().toLowerCase();
  return cleaned ? `name:${cleaned}` : '';
}

/** Canonical key: the first usable remote wins, then the name. */
export function canonicalKeyFor(input: { remotes?: string[]; name?: string | null; directory?: string | null }): string {
  for (const remote of input.remotes || []) {
    const key = remoteCanonicalKey(remote);
    if (key) return key;
  }
  return nameCanonicalKey(input.name || (input.directory ? directoryBasename(input.directory) : ''));
}

/** Deduplicated normalized remotes, preserving first-seen order and case. */
export function mergeRemotes(...lists: Array<readonly string[] | null | undefined>): string[] {
  return uniqueRemotes(...lists).slice(0, MAX_REMOTES);
}

export function uniqueRemotes(...lists: Array<readonly string[] | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const remote of list || []) {
      const normalized = normalizeRemote(remote);
      if (!normalized || seen.has(normalized.toLowerCase())) continue;
      seen.add(normalized.toLowerCase());
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Directories that are not real workspaces: the session-manager's per-project
 * placeholder worktrees (which let OpenCode list other machines' sessions)
 * and Codex's throwaway per-task worktrees.
 */
export function isEphemeralDirectory(directory: string): boolean {
  const d = normalizeDirectory(directory);
  return /\/\.local\/share\/opencode\/session-manager\/projects\//.test(d) || /\/\.codex\/worktrees\//.test(d);
}

/** Device kind from the plugin's device id prefix (`win-`, `mac-`, `linux-`). */
export function deviceKindFromId(deviceId: string, hostDeviceId?: string | null): DeviceKind {
  if (deviceId.startsWith('openclaw')) return 'openclaw-container';
  if (deviceId.startsWith('win-')) return 'windows';
  if (deviceId.startsWith('mac-') || deviceId.startsWith('darwin-')) return 'macos';
  return hostDeviceId && deviceId === hostDeviceId ? 'linux' : 'linux-remote';
}

export function isDeviceKind(value: unknown): value is DeviceKind {
  return typeof value === 'string' && (DEVICE_KINDS as readonly string[]).includes(value);
}

/** A saved definition takes precedence over inferred keys, even for an empty list. */
export function curatedProjectField(clocks: unknown, field: 'git_remotes' | 'workspaces') {
  return (clocks as Record<string, { device?: string }> | null)?.[field]?.device === 'web';
}

export function activeProjectRemotes(
  row: { canonicalKey: string; gitRemotesJson: unknown; syncClockJson: unknown },
  aliases: readonly string[] = [],
): string[] {
  const saved = Array.isArray(row.gitRemotesJson) ? row.gitRemotesJson.filter(v => typeof v === 'string') : [];
  const inferred = curatedProjectField(row.syncClockJson, 'git_remotes') ? []
    : [row.canonicalKey, ...aliases].filter(key => key.startsWith('git:')).map(key => key.slice(4));
  // MAX_REMOTES applies to new plugin reports. Legacy aliases can exceed it.
  return uniqueRemotes(saved, inferred);
}

export type ProjectDefinition = {
  id: string;
  remotes: readonly string[];
  workspaces: readonly {deviceId:string; directory:string; deviceKind?:string}[];
  curatedWorkspaces?: boolean;
  curatedRemotes?: boolean;
};
export type DefinitionMatch = {
  id: string | null;
  candidates: string[];
  matchedBy: 'remote' | 'workspace' | 'both' | null;
};

export function workspacePath(value: string, kind?: string): string {
  const dir = normalizeDirectory(value);
  if (!isAbsoluteDirectory(dir) || /[\u0000-\u001f\u007f]/.test(value) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(dir)
      || isEphemeralDirectory(dir.toLowerCase())) return '';
  return kind === 'windows' || /^[A-Z]:\//.test(dir) ? dir.toLowerCase() : dir;
}

/** Match only pre-authorized candidates. We never consult the filesystem.
 * Distinct sources must agree. Among compatible roots the longest full
 * directory wins. Keep tied or conflicting choices for a human review. */
export function matchProjectDefinition(
  projects: readonly ProjectDefinition[],
  input: {remotes?: readonly string[]; deviceId?: string | null; directory?: string | null},
): DefinitionMatch {
  const remotes = new Set((input.remotes ?? []).map(remoteCanonicalKey).filter(Boolean));
  const byRemote = new Set<string>();
  const paths = new Map<string, number>();
  for (const project of projects) {
    const matchesRemote = project.remotes.some(remote => remotes.has(remoteCanonicalKey(remote)));
    if (project.curatedRemotes && remotes.size && !matchesRemote) continue;
    if (input.directory) {
      for (const ws of project.workspaces) {
        if (input.deviceId && ws.deviceId !== input.deviceId) continue;
        const path = workspacePath(input.directory, ws.deviceKind);
        const root = workspacePath(ws.directory, ws.deviceKind);
        if (root && (path === root || path.startsWith(root + '/'))) {
          paths.set(project.id, Math.max(paths.get(project.id) ?? 0, root.length));
        }
      }
      if (project.curatedWorkspaces && input.deviceId && !paths.has(project.id)) continue;
    }
    if (matchesRemote) byRemote.add(project.id);
  }
  const compatible = [...paths.keys()].filter(id => !byRemote.size || byRemote.has(id));
  const conflict = paths.size && byRemote.size && !compatible.length;
  const longest = compatible.reduce((n,id) => Math.max(n, paths.get(id)!), 0);
  const candidates = (conflict ? [...new Set([...paths.keys(), ...byRemote])] :
    paths.size ? compatible.filter(id => paths.get(id) === longest) : [...byRemote]).sort();
  const id = candidates.length === 1 ? candidates[0] : null;
  return {id, candidates, matchedBy: !id ? null : paths.size ? (byRemote.size ? 'both' : 'workspace') : 'remote'};
}
