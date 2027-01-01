/**
 * Cross-machine project identity, matching the OpenCode session-manager
 * plugin and the shared session import adapter so a PCP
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

import {
  DEVICE_KINDS, deviceKindFromId, directoryBasename, isAbsoluteDirectory, isEphemeralDirectory,
  nameCanonicalKey, normalizeDirectory, normalizeRemote, remoteCanonicalKey,
} from '../../adapters/session-import/project-identity.mjs';

export {
  DEVICE_KINDS, deviceKindFromId, directoryBasename, isAbsoluteDirectory, isEphemeralDirectory,
  nameCanonicalKey, normalizeDirectory, normalizeRemote, remoteCanonicalKey,
};
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const MAX_REMOTES = 20;
export const MAX_DEFINITION_REMOTES = 200;

/** Compare display names for conflicts and labels. Project IDs remain authoritative. */
export function projectNameKey(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** `git:<remote>` or `name:<basename>`; a directory name may contain inner spaces. */
export const CANONICAL_KEY_PATTERN = /^(git|name):(?=\S)[^\u0000-\u001f\u007f]{1,300}(?<=\S)$/;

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
