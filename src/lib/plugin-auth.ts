import { createHash } from 'crypto';
import { and, eq, gt, or, isNull } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { db } from './db';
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
  const [row] = await db.select({ instance: pluginInstances, groups: users.groupsJson, admin: users.isAdmin }).from(pluginInstances)
    .innerJoin(users, eq(users.id, pluginInstances.ownerUserId))
    .where(and(eq(pluginInstances.tokenHash, instanceTokenHash(token)), eq(pluginInstances.revoked, false), gt(pluginInstances.credentialExpiresAt, new Date()))).limit(1);
  if (!row) return null;
  const required = process.env.PCP_OIDC_REQUIRED_GROUP;
  if (required && !row.admin && !(Array.isArray(row.groups) && row.groups.includes(required))) return null;
  return row.instance;
}

export function accountDevice(instance: Pick<Connection, 'scopeSessionId' | 'purpose' | 'clientType'>) {
  return !instance.scopeSessionId && instance.purpose === 'upload' && ['plugin','helper'].includes(instance.clientType);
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
