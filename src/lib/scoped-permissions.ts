import { z } from 'zod';

export const TOKEN_SCOPES = ['global', 'folder', 'session'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

// Scope bounds the resource. These flags independently limit what a client
// may do within that scope. Requests can omit flags. Stored grants are
// complete after normalization.
const permissionFlags = z.object({
  create_folders: z.boolean(),
  delete_folders: z.boolean(),
  create_sessions: z.boolean(),
  delete_sessions: z.boolean(),
  mint_tokens: z.boolean(),
  rename_sessions: z.boolean(),
  read_all: z.boolean(),
  // Global only. Covers project and workspace registration, context sync,
  // session attachment and merge tasks. Pre-0.2.2 grants lack this flag.
  manage_projects: z.boolean(),
});

export type ScopedPermissions = z.infer<typeof permissionFlags>;
export const PERMISSION_KEYS: readonly (keyof ScopedPermissions)[] = permissionFlags.keyof().options;
export const scopedPermissionsSchema = permissionFlags.partial();
