import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { sessions, connectionSessions } from '@/lib/schema';
import { pluginPost, authorizeConnectionSession, pluginError, requireUpload } from '@/lib/plugin-auth';
import { readSiteSettings } from '@/lib/site-settings';
import { completionId, presenceReport, recordSessionPresence, validLease } from '@/lib/session-presence-store';

const schema = z.object({
  native_id: z.string().uuid(),
  lease: presenceReport.strict().refine(validLease).optional(),
  completions: z.array(completionId).max(32).default([]),
  source_fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(body => Boolean(body.lease || body.completions.length));

export const POST = pluginPost({
  schema, invalid: 'INVALID_PRESENCE_REPORT', limit: 8192, authorize: requireUpload,
}, async (instance, body) => {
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
});
