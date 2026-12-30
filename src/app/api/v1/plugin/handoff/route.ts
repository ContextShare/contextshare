import type { NextRequest } from 'next/server';
import { privateJson } from '@/lib/private-json';
import { createHash } from 'crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { sessions, syncReceipts, messages } from '@/lib/schema';
import { authenticatePlugin, authorizeConnectionSession, pluginError } from '@/lib/plugin-auth';
import { buildTranscriptDocument } from '@/lib/agent-markdown';
import { normalizeRecordingMode } from '@/lib/agent-protocol';
export const dynamic = 'force-dynamic';
export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
  const b = z.object({ source_key: z.string().min(1).max(200).optional(), session_id: z.string().min(1).optional() }).strict().safeParse(await request.json().catch(() => null));
  if (!b.success || !(b.data.source_key || b.data.session_id)) return pluginError('INVALID_SOURCE_KEY', 400);
  // An instance can read recorded context owned by its user, never a global credential scope.
  return db.transaction(async tx => {
    const [row] = await tx.select().from(sessions).where(b.data.session_id ? eq(sessions.id, b.data.session_id) : eq(sessions.externalKey, b.data.source_key!)).limit(1).for('share');
    if (!row || !await authorizeConnectionSession(instance, row, 'resume', tx)) return pluginError('SOURCE_NOT_ACCESSIBLE', 404);
    const [receipt] = await tx.select().from(syncReceipts).where(eq(syncReceipts.sessionId, row.id)).limit(1);
    if (!receipt || receipt.state !== 'synced' || !receipt.sourceFingerprint || !receipt.confirmedAt) return pluginError('HANDOFF_UNVERIFIED', 409);
    const turns = await tx.select({ role: messages.role, content: messages.content, ordinal: messages.ordinal }).from(messages).where(eq(messages.sessionId, row.id)).orderBy(asc(messages.ordinal));
    if (!turns.length || turns.at(-1)!.ordinal > receipt.cursor || receipt.snapshotHash !== createHash('sha256').update(JSON.stringify(turns)).digest('hex')) return pluginError('HANDOFF_UNVERIFIED', 409);
    return privateJson({ verified: true, source_key: b.data.source_key, source_fingerprint: receipt.sourceFingerprint,
      confirmed_at: receipt.confirmedAt, session_id: row.id,
      transcript: buildTranscriptDocument({ sessionId: row.id, title: row.title, mode: normalizeRecordingMode(row.mode), messages: turns }),
      notice: 'Verified recorded snapshot. Changes still on an offline source and native provider state are not included.',
    });
  });
}
