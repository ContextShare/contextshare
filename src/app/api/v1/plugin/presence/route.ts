import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { sessions, connectionSessions } from '@/lib/schema';
import { authenticatePlugin, authorizeConnectionSession, pluginError } from '@/lib/plugin-auth';
import { pluginConfigSchema } from '@/lib/plugin-contract';
import { boundedText } from '@/lib/bounded-body';
import { readSiteSettings } from '@/lib/site-settings';
import { completionId, presenceReport, recordSessionPresence, validLease } from '@/lib/session-presence-store';

const schema = z.object({
  native_id: z.string().uuid(),
  lease: presenceReport.strict().refine(validLease).optional(),
  completions: z.array(completionId).max(32).default([]),
  source_fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(body => Boolean(body.lease || body.completions.length));

export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
  if (instance.purpose !== 'upload') return pluginError('UPLOAD_PURPOSE_REQUIRED', 403);
  if (!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) return pluginError('SYNC_DISABLED', 409);
  const parsed = schema.safeParse(await boundedText(request, 8192).then(JSON.parse).catch(() => null));
  if (!parsed.success) return pluginError('INVALID_PRESENCE_REPORT', 400);
  const body = parsed.data;
  const localKey = `${instance.deviceId}:codex:${body.native_id}`;
  const [binding] = await db.select().from(connectionSessions).where(and(
    eq(connectionSessions.instanceId, instance.id), eq(connectionSessions.localKey, localKey),
  )).limit(1);
  const [session] = await db.select().from(sessions).where(and(
    binding ? eq(sessions.id, binding.sessionId) : eq(sessions.externalKey, localKey),
    eq(sessions.ownerUserId, instance.ownerUserId),
  ));
  if (!session || !await authorizeConnectionSession(instance, session, 'upload')) return pluginError('SESSION_NOT_FOUND', 404);
  const { cutoffSeconds } = await readSiteSettings();
  const accepted = await recordSessionPresence(session.id, { reporter: 'codex', lease: body.lease,
    completions: [...new Set(body.completions)], sourceFingerprint: body.source_fingerprint, verifyReceipt: true });
  return NextResponse.json({ lease_accepted: accepted, cutoffSeconds });
}
