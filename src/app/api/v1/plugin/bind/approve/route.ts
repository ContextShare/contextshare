import { NextResponse } from 'next/server';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { events, pluginBindRequests, pluginInstances } from '@/lib/schema';
import { pluginOwnerEndpoint } from '@/lib/plugin-owner-route';
import { pluginError, CONNECTION_TTL_MS } from '@/lib/plugin-auth';
import { normalizePluginConfig, pluginConfigSchema } from '@/lib/plugin-contract';
import { bindCodeHash, bindCodeValid } from '@/lib/plugin-bind';
import { createId } from '@/lib/auth';

export const dynamic = 'force-dynamic';
const bodySchema = z.object({ bind_id: z.string().min(1).max(120), bind_code: z.string(), config: pluginConfigSchema }).strict();
export const POST = pluginOwnerEndpoint(async (request, auth) => {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !bindCodeValid(parsed.data?.bind_code || '')) return pluginError('INVALID_BIND_REQUEST', 400);
  const b = parsed.data;
  const result = await db.transaction(async tx => {
    const [row] = await tx.select().from(pluginBindRequests).where(and(eq(pluginBindRequests.id, b.bind_id), eq(pluginBindRequests.codeHash, bindCodeHash(b.bind_code)), isNull(pluginBindRequests.approvedAt), isNull(pluginBindRequests.claimedAt), gt(pluginBindRequests.expiresAt, new Date()))).for('update');
    if (!row) return null;
    const instanceId = createId('pin');
    const config = normalizePluginConfig(b.config);
    await tx.insert(pluginInstances).values({ id: instanceId, ownerUserId: auth.userId, label: row.label, deviceId: row.deviceId, clientType: row.clientType, credentialExpiresAt: new Date(Date.now() + CONNECTION_TTL_MS), desiredConfig: config, tokenHash: row.credentialHash });
    await tx.update(pluginBindRequests).set({ ownerUserId: auth.userId, instanceId, desiredConfig: config, approvedAt: new Date() }).where(eq(pluginBindRequests.id, row.id));
    await tx.insert(events).values({ id: createId('evt'), action: 'plugin.bound', actor: 'human', detailsJson: { instance_id: instanceId, bind_id: row.id, by: auth.userId } });
    return { instanceId, revision: 1 };
  });
  return result ? NextResponse.json({ ok: true, instance_id: result.instanceId, revision: result.revision }) : pluginError('BIND_MISSING_EXPIRED_OR_CLAIMED', 409);
});
