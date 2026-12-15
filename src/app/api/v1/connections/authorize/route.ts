import { NextRequest, NextResponse } from 'next/server';
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { connectionSessions, pluginInstances, sessions, events } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { pluginError } from '@/lib/plugin-auth';
import { createId } from '@/lib/auth';

export async function POST(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  if (auth.actor.kind !== 'user') return pluginError('OIDC_SIGN_IN_REQUIRED', 403);
  const parsed = z.object({ instance_id: z.string().min(1), session_id: z.string().min(1),
    purpose: z.enum(['upload', 'resume']), native_id: z.string().uuid().optional(),
  }).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return pluginError('INVALID_SESSION_AUTHORIZATION', 400);
  const b = parsed.data;
  return db.transaction(async tx => {
    const [connection] = await tx.select().from(pluginInstances).where(and(eq(pluginInstances.id, b.instance_id), eq(pluginInstances.ownerUserId, auth.userId), eq(pluginInstances.revoked, false), gt(pluginInstances.credentialExpiresAt, new Date()))).for('update');
    const [session] = await tx.select().from(sessions).where(and(eq(sessions.id, b.session_id), eq(sessions.ownerUserId, auth.userId))).for('share');
    if (!connection || !session || session.archived || session.sessionClass === 'group' || connection.scopeSessionId) return pluginError('SESSION_OR_CONNECTION_OUTSIDE_OWNER', 403);
    if (b.purpose === 'upload' && (!b.native_id || connection.purpose !== 'upload')) return pluginError('UPLOAD_NATIVE_ID_REQUIRED', 400);
    const localKey = b.purpose === 'upload' ? `${connection.deviceId}:codex:${b.native_id}` : null;
    if (localKey) {
      const [existing] = await tx.select().from(sessions).where(eq(sessions.externalKey, localKey)).limit(1);
      const [binding] = await tx.select().from(connectionSessions).where(and(eq(connectionSessions.instanceId, connection.id), eq(connectionSessions.localKey, localKey))).limit(1);
      if ((existing && existing.id !== session.id) || (binding && binding.sessionId !== session.id)) return pluginError('LOCAL_SESSION_ALREADY_BOUND', 409);
    }
    const expiresAt = new Date(Math.min(connection.credentialExpiresAt!.getTime(), Date.now() + (b.purpose === 'resume' ? 3600000 : 86400000)));
    // Sync and Approval both depend on the original, non-expiring upload binding.
    // A temporary grant must never replace it, even for the same native UUID.
    const [written] = await tx.insert(connectionSessions)
      .values({ instanceId: connection.id, sessionId: session.id, purpose: b.purpose, localKey, expiresAt })
      .onConflictDoUpdate({
        target: [connectionSessions.instanceId, connectionSessions.sessionId, connectionSessions.purpose],
        set: { localKey, expiresAt },
        where: b.purpose === 'upload' ? isNotNull(connectionSessions.expiresAt) : undefined,
      }).returning({ instanceId: connectionSessions.instanceId });
    if (!written) return pluginError('PERMANENT_UPLOAD_BINDING_PROTECTED', 409);
    await tx.insert(events).values({ id: createId('evt'), sessionId: session.id, action: 'connection.session_authorized', actor: `human:${auth.userId}`, detailsJson: { instance_id: connection.id, purpose: b.purpose, expires_at: expiresAt } });
    return NextResponse.json({ session_id: session.id, instance_id: connection.id, purpose: b.purpose, expires_at: expiresAt });
  });
}
