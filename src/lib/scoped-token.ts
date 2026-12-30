import { eq } from 'drizzle-orm';
import { db } from './db';
import { scopedTokens } from './schema';
import { verifyToken } from './auth';
import { PERMISSION_KEYS, type ScopedPermissions, type TokenScope } from './scoped-permissions';

export { PERMISSION_KEYS, type ScopedPermissions, type TokenScope };

const NO_PERMISSIONS = Object.fromEntries(PERMISSION_KEYS.map(key => [key, false])) as ScopedPermissions;

export const FULL_PERMISSIONS: ScopedPermissions = {
  create_folders: true,
  delete_folders: true,
  create_sessions: true,
  delete_sessions: true,
  mint_tokens: true,
  rename_sessions: true,
  read_all: true,
  manage_projects: true,
};

export function defaultPermissionsForScope(scope: TokenScope): ScopedPermissions {
  switch (scope) {
    case 'global':
      return { ...FULL_PERMISSIONS };
    case 'folder':
      return {
        ...NO_PERMISSIONS,
        create_sessions: true,
        delete_sessions: true,
        mint_tokens: true,
        rename_sessions: true,
        read_all: true,
      };
    case 'session':
      return { ...NO_PERMISSIONS };
  }
}

/** New API tokens start with every permission denied. Stored tokens may rely on scope defaults. */
export function permissionsForCreation(input: Partial<ScopedPermissions> | undefined, scope: TokenScope) {
  return normalizePermissions({ ...NO_PERMISSIONS, ...input }, scope);
}

/**
 * Merge caller-supplied permission booleans over the scope defaults, then clamp
 * so a folder token can never grant folder-wide powers and a session token can
 * never grant cross-session powers.
 */
export function normalizePermissions(input: unknown, scope: TokenScope): ScopedPermissions {
  const base = defaultPermissionsForScope(scope);
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of PERMISSION_KEYS) {
      if (typeof record[key] === 'boolean') base[key] = record[key] as boolean;
    }
    // Never widen a token minted before the flag existed.
    if (typeof record.manage_projects !== 'boolean') base.manage_projects = false;
  }
  // Projects are instance-wide objects; folder and session tokens cannot manage them.
  if (scope !== 'global') base.manage_projects = false;
  if (scope === 'folder') {
    base.create_folders = false;
    base.delete_folders = false;
  }
  if (scope === 'session') {
    base.create_folders = false;
    base.delete_folders = false;
    base.create_sessions = false;
    base.delete_sessions = false;
    base.mint_tokens = false;
    base.read_all = false;
  }
  return base;
}

export interface ResolvedScopedToken {
  id: string;
  name: string;
  scope: TokenScope;
  folderId: string | null;
  sessionId: string | null;
  permissions: ScopedPermissions;
}

/** Check resource scope independently of the permission for the operation. */
export function coversSession(token: ResolvedScopedToken, id: string, topicId: string | null) {
  return token.scope === 'global'
    || (token.scope === 'folder' && topicId === token.folderId)
    || (token.scope === 'session' && id === token.sessionId);
}

/**
 * Resolve a raw bearer token against `scoped_tokens`. Returns null when the
 * token is unknown, revoked, or expired. Updates `last_used_at` on success.
 */
export async function resolveScopedToken(token: string): Promise<ResolvedScopedToken | null> {
  const prefix = token.substring(0, 16);
  const candidates = await db
    .select()
    .from(scopedTokens)
    .where(eq(scopedTokens.tokenPrefix, prefix))
    .limit(10);

  for (const candidate of candidates) {
    const valid = await verifyToken(token, candidate.tokenHash, candidate.salt);
    if (!valid) continue;
    if (candidate.revoked) return null;
    if (candidate.expiresAt && candidate.expiresAt < new Date()) return null;

    await db.update(scopedTokens).set({ lastUsedAt: new Date() }).where(eq(scopedTokens.id, candidate.id));

    return {
      id: candidate.id,
      name: candidate.name,
      scope: candidate.scope as TokenScope,
      folderId: candidate.folderId ?? null,
      sessionId: candidate.sessionId ?? null,
      permissions: normalizePermissions(candidate.permissionsJson, candidate.scope as TokenScope),
    };
  }

  return null;
}
