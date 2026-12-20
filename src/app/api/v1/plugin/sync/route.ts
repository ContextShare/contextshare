import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { messageSyncKeys, messages, pluginInstances } from '@/lib/schema';
import { accountDevice, authenticatePlugin, pluginError } from '@/lib/plugin-auth';
import { pluginConfigSchema } from '@/lib/plugin-contract';
import { mergeDelegatedRecording, recordingSession } from '@/lib/delegation-recording';
import { lastImportOrdinal } from '@/lib/import-receipts';
import { mergeMessagesSchema } from '@/lib/project-validations';
import { verifySessionWriterLock, LifecycleError } from '@/lib/session-writer-lock';
import { syncSnapshotHash, upsertSyncReceipt, syncReceiptJson } from '@/lib/sync-receipts';
import { statsEnabled } from '@features/stats/sync';

export const dynamic = 'force-dynamic';
import { adapter, nativeId } from '@/lib/launch-parent';
const bodySchema = z.object({ native_id:nativeId.optional(),adapter:adapter.optional(), session_id: z.string().min(1).optional(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().trim().max(200).optional(),
  messages: mergeMessagesSchema.shape.messages.min(0),
  run_id: z.string().uuid().optional(),
  expected_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expected_ids: z.array(z.string().min(1).max(200)).max(20000).optional(),
}).strict().refine(body => Boolean(body.expected_ids) === Boolean(body.expected_hash) && (!body.expected_ids || body.messages.length === 0));
// Old Codex releases could hash a user turn together with an injected
// context block. Replaying its clean ID must not append a second copy or
// rewrite an existing message. A conflict preserves the original for review.
function oldPrompt(content:string) {
  const open=/^[ \t]*<pcp_context(?=[\s>])/gm, close='</pcp_context>';
  let offset=0, text='', match;
  while ((match=open.exec(content))) {
    const end=content.indexOf(close,open.lastIndex);
    if(end<0) return;
    text+=content.slice(offset,match.index);
    offset=end+close.length;
    if(content[offset]==='\r') offset++;
    if(content[offset]==='\n') offset++;
    open.lastIndex=offset;
  }
  if(offset) return (text+content.slice(offset)).trim();
}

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
  const provider = b.adapter ?? 'codex';
  const allowStats = !!b.expected_ids && !!b.run_id && accountDevice(instance) &&
    (provider === 'codex' || provider === 'opencode') && await statsEnabled(instance.ownerUserId);
  try { return await db.transaction(async (tx) => {
    const session = await recordingSession(tx, instance, b, true);
    await verifySessionWriterLock(tx, session.id, b.run_id, `plugin:${instance.id}`);
    const key = session.externalKey || session.id;
    // Verification batches contain no appends. Bind the digest to exactly the
    // same rows checked below, even if the reviewer edits or deletes a message.
    const rows = tx.select().from(messages).where(eq(messages.sessionId, session.id));
    const recorded = b.expected_ids ? await rows.orderBy(asc(messages.ordinal)).for('share') : await rows;
    const keys = tx.select().from(messageSyncKeys).where(eq(messageSyncKeys.sessionId, session.id));
    const aliases = b.expected_ids ? await keys.for('share') : await keys;
    const byId = new Map(recorded.map(row => [row.id, row]));
    const byExternal = new Map(recorded.filter(row => row.externalMessageId).map(row => [row.externalMessageId!, row]));
    for (const alias of aliases) { const row = byId.get(alias.messageId); if (row) byExternal.set(alias.externalId, row); }
    const incoming = new Map<string, string>();
    const unseen = b.messages.filter(m=>m.provider==='codex' && !byExternal.has(m.external_id));
    const reprojected = unseen.length>0 && (b.adapter??'codex')==='codex' && recorded.some(row=>{
      if (row.provider!=='codex' || !row.content.includes('<pcp_context')) return false;
      const text=oldPrompt(row.content);
      return !!text && unseen.some(m=>m.role===row.role && m.content===text &&
        (row.providerTimestamp?.getTime()??null)===(m.provider_timestamp ? Date.parse(m.provider_timestamp) : null));
    });
    const collision = reprojected || b.messages.some(message => {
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
      const expected = b.expected_ids.map(id => { const row = byExternal.get(id); return row ? [id, row.role, row.content] : null; });
      verified = expected.every(row => row !== null) && createHash('sha256').update(JSON.stringify(expected)).digest('hex') === b.expected_hash;
    }
    const snapshotHash = verified ? syncSnapshotHash(recorded) : null;
    const mismatch = Boolean(b.expected_ids && !verified);
    const statsWriter = allowStats && verified && b.run_id && !session.archived && session.agentName === provider
      ? {instanceId: instance.id, runId: b.run_id} : undefined;
    const receipt = await upsertSyncReceipt({ sessionId: session.id, sourceKey: key, provider:b.adapter ?? 'codex', deviceId: instance.deviceId,
      sourceFingerprint: b.fingerprint, snapshotHash, statsWriter, cursor: await lastImportOrdinal(tx, session.id),
      state: mismatch ? 'failed' : verified ? 'synced' : 'queued', lastError: mismatch ? 'REMOTE_TRANSCRIPT_MISMATCH' : null }, tx);
    if (mismatch) return pluginError('REMOTE_TRANSCRIPT_MISMATCH', 409);
    if (verified) await tx.update(pluginInstances).set({ lastConfirmedSyncAt: new Date() }).where(eq(pluginInstances.id, instance.id));
    return NextResponse.json({ session_id: session.id, external_key: key, verified, appended: merged.appended, sync: syncReceiptJson(receipt),
      ...(statsWriter ? {stats_version: 1, stats_timing_version: 1, stats_detail_version: 1} : {}) }, {headers: {'Cache-Control': 'private, no-store'}});
  }); } catch (error) {
    if (error instanceof LifecycleError) return pluginError(error.code,error.status);
    throw error;
  }
}
