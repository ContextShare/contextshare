import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { sessions, messageSyncKeys, messages, pluginInstances } from '@/lib/schema';
import { authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { pluginConfigSchema } from '@/lib/plugin-contract';
import { mergeDelegatedRecording, recordingSession } from '@/lib/delegation-recording';
import { lastImportOrdinal } from '@/lib/import-receipts';
import { mergeMessagesSchema } from '@/lib/project-validations';
import { verifySessionWriterLock, LifecycleError } from '@/lib/session-writer-lock';
import { upsertSyncReceipt, syncReceiptJson } from '@/lib/sync-receipts';

export const dynamic = 'force-dynamic';
import { adapter, nativeId } from '@/lib/launch-parent';
const bodySchema = z.object({ native_id:nativeId.optional(),adapter:adapter.optional(), session_id: z.string().min(1).optional(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().trim().max(200).optional(),
  messages: mergeMessagesSchema.shape.messages.min(0),
  run_id: z.string().uuid().optional(),
  expected_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expected_ids: z.array(z.string().min(1).max(200)).max(20000).optional(),
}).strict().refine(body => Boolean(body.expected_ids) === Boolean(body.expected_hash) && (!body.expected_ids || body.messages.length === 0));
export async function POST(request: NextRequest) {
  const instance = await authenticatePlugin(request);
  if (!instance) return pluginError('INSTANCE_CREDENTIAL_REJECTED', 401);
  if (instance.purpose !== 'upload') return pluginError('UPLOAD_PURPOSE_REQUIRED', 403);
  if (!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) return pluginError('SYNC_DISABLED', 409);
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return pluginError('INVALID_TRANSCRIPT_BATCH', 400);
  const b = parsed.data;
  if (!instance.scopeSessionId && !b.native_id) return pluginError('NATIVE_ID_REQUIRED', 400);
  if (b.session_id && b.session_id !== instance.scopeSessionId) return pluginError('SESSION_OUTSIDE_CONNECTION_SCOPE', 403);
  try { return await db.transaction(async (tx) => {
    const session = await recordingSession(tx, instance, b, true);
    await verifySessionWriterLock(tx, session.id, b.run_id, `plugin:${instance.id}`);
    const key = session.externalKey || session.id;
    const recorded = await tx.select().from(messages).where(eq(messages.sessionId, session.id));
    const aliases = await tx.select().from(messageSyncKeys).where(eq(messageSyncKeys.sessionId, session.id));
    const byId = new Map(recorded.map(row => [row.id, row]));
    const byExternal = new Map(recorded.filter(row => row.externalMessageId).map(row => [row.externalMessageId!, row]));
    for (const alias of aliases) { const row = byId.get(alias.messageId); if (row) byExternal.set(alias.externalId, row); }
    const incoming = new Map<string, string>();
    const collision = b.messages.some(message => {
      const row = byExternal.get(message.external_id);
      const shape = JSON.stringify([message.role, message.content]);
      const duplicate = incoming.has(message.external_id) && incoming.get(message.external_id) !== shape;
      incoming.set(message.external_id, shape);
      return duplicate || (row && (row.role !== message.role || row.content !== message.content));
    });
    if (collision) {
      await upsertSyncReceipt({sessionId:session.id,sourceKey:key,provider:b.adapter ?? 'codex',deviceId:instance.deviceId,
        state:'conflict',lastError:'MESSAGE_ID_CONTENT_CONFLICT'},tx);
      return pluginError('MESSAGE_ID_CONTENT_CONFLICT',409);
    }
    const merged = await mergeDelegatedRecording(tx,instance,session,b.messages);
    if (!merged.ok) return pluginError(merged.code, merged.status);
    let verified = false;
    if (b.expected_ids) {
      const aliases = await tx.select({ id: messageSyncKeys.externalId }).from(messageSyncKeys).where(eq(messageSyncKeys.sessionId, session.id));
      const originals = await tx.select({ id: messages.externalMessageId }).from(messages).where(eq(messages.sessionId, session.id));
      const present = new Set([...aliases, ...originals].map(x => x.id));
      const expected = b.expected_ids.map(id => { const row = byExternal.get(id); return row ? [id, row.role, row.content] : null; });
      verified = b.expected_ids.every(id => present.has(id)) && createHash('sha256').update(JSON.stringify(expected)).digest('hex') === b.expected_hash;
    }
    const snapshot = verified ? await tx.select({ role: messages.role, content: messages.content, ordinal: messages.ordinal }).from(messages).where(eq(messages.sessionId, session.id)).orderBy(asc(messages.ordinal)) : null;
    const snapshotHash = snapshot ? createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') : null;
    const mismatch = Boolean(b.expected_ids && !verified);
    const receipt = await upsertSyncReceipt({ sessionId: session.id, sourceKey: key, provider:b.adapter ?? 'codex', deviceId: instance.deviceId,
      sourceFingerprint: b.fingerprint, snapshotHash, cursor: await lastImportOrdinal(tx, session.id),
      state: mismatch ? 'failed' : verified ? 'synced' : 'queued', lastError: mismatch ? 'REMOTE_TRANSCRIPT_MISMATCH' : null }, tx);
    if (mismatch) return pluginError('REMOTE_TRANSCRIPT_MISMATCH', 409);
    if (verified) await tx.update(pluginInstances).set({ lastConfirmedSyncAt: new Date() }).where(eq(pluginInstances.id, instance.id));
    return NextResponse.json({ session_id: session.id, external_key: key, verified, appended: merged.appended, sync: syncReceiptJson(receipt) });
  }); } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    throw error;
  }
}
