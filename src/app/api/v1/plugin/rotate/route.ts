import { NextResponse } from 'next/server';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { pluginInstances, events } from '@/lib/schema';
import { pluginPost, pluginError, CONNECTION_TTL_MS } from '@/lib/plugin-auth';
import { createId } from '@/lib/auth';

// The client persists its new secret before exchanging its hash. A lost response
// is recovered by checking in with that secret; the old secret is never revived.
export const POST = pluginPost({
  schema: z.object({ credential_hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), invalid: 'NEW_CREDENTIAL_HASH_REQUIRED',
  authorize: instance => instance.clientType === 'manual' ? pluginError('MANUAL_CREDENTIAL_CANNOT_EXTEND_EXPIRY', 403) : undefined,
}, async (instance, {credential_hash: tokenHash}) => {
  if (tokenHash === instance.tokenHash) return pluginError('NEW_CREDENTIAL_HASH_REQUIRED', 400);
  return db.transaction(async tx => {
    const expiresAt = new Date(Date.now() + CONNECTION_TTL_MS);
    const [row] = await tx.update(pluginInstances).set({ tokenHash, rotatedAt: new Date(), credentialExpiresAt: expiresAt })
      .where(and(eq(pluginInstances.id, instance.id), eq(pluginInstances.tokenHash, instance.tokenHash), eq(pluginInstances.revoked, false), gt(pluginInstances.credentialExpiresAt, new Date()))).returning({ id: pluginInstances.id });
    if (!row) return pluginError('ROTATION_REJECTED', 409);
    await tx.insert(events).values({ id: createId('evt'), action: 'connection.rotated', actor: `plugin:${row.id}` });
    return NextResponse.json({ instance_id: row.id, expires_at: expiresAt }, { headers: { 'Cache-Control': 'no-store' } });
  });
});
