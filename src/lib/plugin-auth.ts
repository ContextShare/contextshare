import { oidcMember } from '@/lib/oidc-access';
import { createHash } from 'crypto';
import { and, eq, gt, or, sql, isNull } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import type { ZodType, ZodTypeDef } from 'zod';
import { boundedJson } from './bounded-body';
import { db } from './db';
import { pluginConfigSchema } from './plugin-contract';
import { pluginInstances, users, sessions, connectionSessions } from './schema';

export const CONNECTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const instanceTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export function pluginError(code: string, status: number) {
  return NextResponse.json({ code, error: `Unable to sync connection: connection authorization / request - ${code}` }, { status });
}
export type Connection = typeof pluginInstances.$inferSelect;
export async function authenticatePlugin(request: NextRequest): Promise<Connection | null> {
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '') || '';
  if (!/^pcpi_[a-f0-9]{64}$/.test(token)) return null;
  const [row] = await db.select({ instance: pluginInstances }).from(pluginInstances)
    .innerJoin(users, eq(users.id, pluginInstances.ownerUserId))
    .where(and(eq(pluginInstances.tokenHash, instanceTokenHash(token)), eq(pluginInstances.revoked, false), gt(pluginInstances.credentialExpiresAt, new Date()),
      oidcMember({admin:sql`${users.isAdmin}`, groups:sql`${users.groupsJson}`}))).limit(1);
  if (!row) return null;
  return row.instance;
}

export function accountDevice(instance: Pick<Connection, 'scopeSessionId' | 'purpose' | 'clientType'>) {
  return !instance.scopeSessionId && instance.purpose === 'upload' && ['plugin','helper'].includes(instance.clientType);
}

export function requireUpload(instance: Connection) {
  if (instance.purpose !== 'upload') return pluginError('UPLOAD_PURPOSE_REQUIRED', 403);
  if (!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) return pluginError('SYNC_DISABLED', 409);
}

/** Check the instance and its operation before reading any request body.
 * The handler still verifies the requested session and writer. */
export function pluginPost<T>(action: {
  schema: ZodType<T, ZodTypeDef, unknown>;
  invalid: string;
  limit?: number;
  authorize?: (instance: Connection) => NextResponse | undefined;
}, handle: (instance: Connection, body: T) => Promise<NextResponse>) {
  return async (request: NextRequest) => {
    const instance = await authenticatePlugin(request);
    if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
    const denial = action.authorize?.(instance);
    if (denial) return denial;
    const raw = action.limit === undefined ? await request.json().catch(() => null) : await boundedJson(request, action.limit);
    const parsed = action.schema.safeParse(raw);
    return parsed.success ? handle(instance, parsed.data) : pluginError(action.invalid, 400);
  };
}

/** Shared operation, owner and resource gate for installed and direct API clients. */
export async function authorizeConnectionSession(instance: Connection, session: typeof sessions.$inferSelect, operation: 'upload' | 'resume', tx: Pick<typeof db, 'select'> = db) {
  if (session.ownerUserId !== instance.ownerUserId || session.archived || session.sessionClass === 'group') return false;
  if (instance.scopeSessionId) return instance.scopeSessionId === session.id && instance.purpose === operation;
  if (operation === 'resume' && accountDevice(instance)) return true;
  if (operation === 'upload' && instance.purpose !== 'upload') return false;
  const [grant] = await tx.select().from(connectionSessions).where(and(eq(connectionSessions.instanceId, instance.id), eq(connectionSessions.sessionId, session.id), eq(connectionSessions.purpose, operation), or(isNull(connectionSessions.expiresAt), gt(connectionSessions.expiresAt, new Date())))).limit(1);
  return Boolean(grant);
}
