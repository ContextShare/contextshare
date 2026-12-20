import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { pluginInstances, events, sessions } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { instanceTokenHash, pluginError } from '@/lib/plugin-auth';
import { isPluginOutdated, normalizePluginConfig, pluginConfigSchema, releaseInfo } from '@/lib/plugin-contract';
import { createId } from '@/lib/auth';

export const dynamic = 'force-dynamic';
const connectionLabel = z.string().regex(/^[^\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+$/).trim().min(1).max(80);

export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  if (auth.actor.kind !== 'user') return pluginError('OIDC_SIGN_IN_REQUIRED', 403);
  const rows = await db.select({ id: pluginInstances.id, device_id: pluginInstances.deviceId,
    label: pluginInstances.label, desired_config: pluginInstances.desiredConfig, revision: pluginInstances.revision,
    client_type: pluginInstances.clientType, purpose: pluginInstances.purpose, session_id: pluginInstances.scopeSessionId,
    expires_at: pluginInstances.credentialExpiresAt, last_confirmed_sync_at: pluginInstances.lastConfirmedSyncAt,
    report: pluginInstances.report, last_seen_at: pluginInstances.lastSeenAt, revoked: pluginInstances.revoked,
  }).from(pluginInstances).where(eq(pluginInstances.ownerUserId, auth.userId)).orderBy(
    sql`${pluginInstances.lastConfirmedSyncAt} DESC NULLS LAST`,
    sql`${pluginInstances.lastSeenAt} DESC NULLS LAST`,
    desc(pluginInstances.createdAt), desc(pluginInstances.id),
  );
  const release = releaseInfo();
  return NextResponse.json({ instances: rows.map(row => {
    const report = row.report as { plugin_version?: string };
    return { ...row,
      outdated: row.client_type !== 'manual' && !row.revoked && !!row.expires_at && row.expires_at.getTime() > Date.now()
        && isPluginOutdated(report?.plugin_version, release.version),
      desired_config: normalizePluginConfig(pluginConfigSchema.parse(row.desired_config))
    };
  }), release }, { headers: { 'Cache-Control': 'private, no-store' } });
}
export async function POST(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  if (auth.actor.kind !== 'user') return pluginError('OIDC_SIGN_IN_REQUIRED', 403);
  const parsed = z.object({ label: connectionLabel,
    device_id: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/), config: pluginConfigSchema,
    client_type: z.literal('manual').optional(), purpose: z.enum(['upload', 'resume']).optional(),
    session_id: z.string().min(1).optional(), expires_in: z.enum(['1h', '24h']).optional() }).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return pluginError('INVALID_SETTINGS', 400);
  const b = parsed.data;
  if (!b.purpose || !b.session_id || !b.expires_in) return pluginError('PURPOSE_SESSION_EXPIRY_REQUIRED', 400);
  if (b.session_id) {
    const [session] = await db.select().from(sessions).where(and(eq(sessions.id, b.session_id), eq(sessions.ownerUserId, auth.userId))).limit(1);
    if (!session || session.archived || session.sessionClass === 'group') return pluginError('SESSION_OUTSIDE_OWNER', 403);
  }
  if (b.purpose === 'resume' && (!b.session_id || b.expires_in !== '1h')) return pluginError('RESUME_REQUIRES_ONE_SESSION_ONE_HOUR', 400);
  const expires = new Date(Date.now() + (b.expires_in === '1h' || b.purpose === 'resume' ? 3600000 : 86400000));
  const token = 'pcpi_' + randomBytes(32).toString('hex');
  const id = createId('pin');
  await db.transaction(async (tx) => {
    await tx.insert(pluginInstances).values({ id, ownerUserId: auth.userId, label: parsed.data.label,
      deviceId: parsed.data.device_id, clientType: b.client_type || 'manual', purpose: b.purpose || 'upload', scopeSessionId: b.session_id || null, credentialExpiresAt: expires, desiredConfig: normalizePluginConfig(parsed.data.config), tokenHash: instanceTokenHash(token) });
    await tx.insert(events).values({ id: createId('evt'), action: 'plugin.enrolled', actor: 'human', detailsJson: { instance_id: id, by: auth.userId } });
  });
  return NextResponse.json({ id, token, revision: 1, expires_at: expires }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}
export async function PATCH(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  if (auth.actor.kind !== 'user') return pluginError('OIDC_SIGN_IN_REQUIRED', 403);
  const parsed = z.object({
    id: z.string().min(1), revision: z.number().int().positive().max(2147483646),
    label: connectionLabel.optional(), config: pluginConfigSchema.optional(), revoke: z.literal(true).optional(),
  }).strict().refine(x => [x.label, x.config, x.revoke].filter(v => v !== undefined).length === 1)
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) return pluginError('INVALID_SETTINGS', 400);
  const b = parsed.data;
  const result = await db.transaction(async (tx) => {
    // A display-only rename must not change the device identity, credentials,
    // writer grants or desired_config (which also fences pending approvals).
    const [row] = await tx.update(pluginInstances).set({
      ...(b.label ? { label: b.label } : {}),
      ...(b.config ? { desiredConfig: normalizePluginConfig(b.config) } : {}),
      ...(b.revoke ? { revoked: true } : {}), revision: b.revision + 1, updatedAt: new Date(),
    }).where(and(eq(pluginInstances.id, b.id), eq(pluginInstances.ownerUserId, auth.userId),
      eq(pluginInstances.revision, b.revision), eq(pluginInstances.revoked, false))).returning({ id: pluginInstances.id });
    if (row) await tx.insert(events).values({ id: createId('evt'), action: b.revoke ? 'plugin.revoked' : b.label ? 'plugin.renamed' : 'plugin.settings_changed', actor: 'human',
      detailsJson: { instance_id: b.id, revision: b.revision + 1, config: b.config ? normalizePluginConfig(b.config) : undefined, by: auth.userId } });
    return row;
  });
  return result ? NextResponse.json({ ok: true, revision: b.revision + 1 }) : pluginError('INSTANCE_MISSING_OR_REVISION_CHANGED', 409);
}
