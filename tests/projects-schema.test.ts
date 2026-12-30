import { describe, it, expect } from 'vitest';
import { PROJECT_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS } from '../src/lib/setup-schema';
import { normalizePermissions, permissionsForCreation } from '../src/lib/scoped-token';
import { createScopedTokenSchema, scopedPermissionsSchema } from '../src/lib/validations';

describe('migration 013 (projects)', () => {
  it('is additive: new tables, nullable or defaulted columns, indexes; nothing destructive', () => {
    for (const statement of PROJECT_SCHEMA_STATEMENTS) {
      expect(statement).toMatch(/^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|ALTER TABLE (sessions|messages) ADD COLUMN IF NOT EXISTS)/);
      expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
      if (statement.startsWith('ALTER TABLE')) expect(statement).toMatch(/(NOT NULL DEFAULT|^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ text( REFERENCES [^ ]+ ON DELETE SET NULL)?$)/);
    }
  });

  it('runs after the identity tables it references', () => {
    const users = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS users'));
    const projects = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS projects'));
    expect(users).toBeGreaterThan(-1);
    expect(projects).toBeGreaterThan(users);
  });
});

describe('scoped token permission defaults', () => {
  const none = {
    create_folders: false, delete_folders: false, create_sessions: false, delete_sessions: false,
    mint_tokens: false, rename_sessions: false, read_all: false, manage_projects: false,
  };
  const folder = {
    ...none, create_sessions: true, delete_sessions: true, mint_tokens: true, rename_sessions: true, read_all: true,
  };
  const all = { ...folder, create_folders: true, delete_folders: true, manage_projects: true };

  it('keeps requests partial, strips unknown keys and validates every flag as a boolean', () => {
    expect(scopedPermissionsSchema.parse({ read_all: false, unexpected: true })).toEqual({ read_all: false });
    expect(scopedPermissionsSchema.parse(all)).toEqual(all);
    for (const key of Object.keys(all)) expect(scopedPermissionsSchema.safeParse({ [key]: 1 }).success).toBe(false);
  });

  it('issues only explicit grants within the selected scope', () => {
    for (const scope of ['global', 'folder', 'session'] as const) expect(permissionsForCreation(undefined, scope)).toEqual(none);
    expect(permissionsForCreation({ read_all: true }, 'global')).toEqual({ ...none, read_all: true });
    expect(permissionsForCreation(all, 'folder')).toEqual(folder);
    expect(permissionsForCreation(all, 'session')).toEqual({ ...none, rename_sessions: true });
  });

  it('retains stored scope defaults and the legacy project restriction', () => {
    expect(normalizePermissions(undefined, 'global')).toEqual(all);
    expect(normalizePermissions({}, 'global')).toEqual({ ...all, manage_projects: false });
    expect(normalizePermissions(undefined, 'folder')).toEqual(folder);
    expect(normalizePermissions(undefined, 'session')).toEqual(none);
  });
});

describe('manage_projects scoped-token permission', () => {
  it.each([true, false])('preserves the UI selection %s through request validation', (selected) => {
    const request = createScopedTokenSchema.parse({
      name: 'session-sync', scope: 'global',
      permissions: { read_all: true, create_sessions: true, mint_tokens: true, manage_projects: selected },
    });
    expect(request.permissions).toHaveProperty('manage_projects', selected);
    expect(normalizePermissions(request.permissions, request.scope).manage_projects).toBe(selected);
  });

  it.each(['folder', 'session'] as const)('cannot grant project management through a %s request', (scope) => {
    const request = createScopedTokenSchema.parse({
      name: 'restricted', scope, folder_id: 'top_a', session_id: 'ses_a',
      permissions: { manage_projects: true },
    });
    expect(normalizePermissions(request.permissions, request.scope).manage_projects).toBe(false);
  });

  it('rejects non-boolean project permissions instead of silently discarding them', () => {
    expect(createScopedTokenSchema.safeParse({
      name: 'invalid', scope: 'global', permissions: { manage_projects: 'true' },
    }).success).toBe(false);
  });

  it('keeps legacy request payloads without the new checkbox restricted', () => {
    const request = createScopedTokenSchema.parse({
      name: 'older-client', scope: 'global', permissions: { read_all: true },
    });
    expect(normalizePermissions(request.permissions, request.scope).manage_projects).toBe(false);
  });

  it('is never granted implicitly to a token minted before it existed', () => {
    const legacy = { read_all: true, mint_tokens: true, create_sessions: true, create_folders: false, delete_folders: false, delete_sessions: false, rename_sessions: false };
    expect(normalizePermissions(legacy, 'global').manage_projects).toBe(false);
    expect(normalizePermissions({ ...legacy, manage_projects: true }, 'global').manage_projects).toBe(true);
  });

  it('defaults on for a new global token and is clamped off for folder and session tokens', () => {
    expect(normalizePermissions(undefined, 'global').manage_projects).toBe(true);
    expect(normalizePermissions({ manage_projects: true }, 'folder').manage_projects).toBe(false);
    expect(normalizePermissions({ manage_projects: true }, 'session').manage_projects).toBe(false);
  });
});
