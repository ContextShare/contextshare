import { NextResponse, NextRequest } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { managerRequest } from '@/lib/manager-route';
import { coversSession } from '@/lib/scoped-token';
import { findSessionByExternalKey } from '@/lib/manager-store';
import { managerSessionKey } from '@/lib/manager-session-key';
import { db } from '@/lib/db';
import { importReceipts, messages, sessions, syncReceipts } from '@/lib/schema';
import { syncReceiptJson, SYNC_STATES, upsertSyncReceipt, type SyncState } from '@/lib/sync-receipts';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

/**
 * Resolve an external session key: `GET /api/v1/manager/sessions/by-key/<key>`
 * with a scoped token (requires `read_all`).
 *
 * This is the cursor probe a sync worker uses before uploading: it reports how
 * many messages PCP already holds for that source transcript, so the worker can
 * resume rather than re-send. A key outside the token's scope reports `found:
 * false` rather than 403, so the boundary cannot be used to test for the
 * existence of sessions the token may not read.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { key: string } },
) {
  const consequence = 'Unable to resolve session';
  return managerRequest(request, {
    permission: 'read_all', consequence,
    operation: 'external session lookup', cause: 'internal error occurred',
    logCause: 'token verification, external key validation, or session lookup failed',
  }, async token => {
    const key = managerSessionKey(params.key, `${consequence}: scoped token manager / external key validation`);
    if ('response' in key) return key.response;
    const { externalKey } = key;
    const session = await findSessionByExternalKey(externalKey);
    if (!session || !coversSession(token, session.id, session.topicId)) {
      return NextResponse.json({ found: false, external_key: externalKey });
    }

    // Legacy clients slice the source transcript at message_count. A physically
    // removed mirror turn still consumes its original position in that stream.
    const [cursor] = await db.select({
      visible: sql<number>`count(*)::int`,
      removed: sql<number>`(select count(*)::int from ${importReceipts} where session_id = ${session.id} and removed)`,
      last: sql<number>`greatest(coalesce(max(${messages.ordinal}), 0), (select coalesce(max(ordinal), 0) from ${importReceipts} where session_id = ${session.id}))`,
    }).from(messages).where(eq(messages.sessionId, session.id));
    const messageCount = Number(cursor.visible) + Number(cursor.removed);
    const [receipt] = await db.select().from(syncReceipts).where(eq(syncReceipts.sessionId, session.id)).limit(1);

    return NextResponse.json({
      found: true,
      external_key: externalKey,
      session_id: session.id,
      title: session.title,
      mode: session.mode,
      message_count: messageCount,
      visible_message_count: Number(cursor.visible),
      last_ordinal: Number(cursor.last),
      sync: syncReceiptJson(receipt),
    });
  });
}

const receiptSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  device_id: z.string().trim().min(1).max(120).nullable().optional(),
  source_fingerprint: z.string().trim().min(1).max(256).nullable().optional(),
  source_updated_at: z.string().datetime({ offset: true }).nullable().optional(),
  cursor: z.number().int().min(0),
  state: z.enum(SYNC_STATES),
  last_error: z.string().max(2000).nullable().optional(),
  deployment_version: z.string().trim().max(120).nullable().optional(),
}).strict();

/**
 * Record a server-confirmed sync attempt for the stable external session key.
 * The receipt contains metadata only; transcript contents and credentials are
 * never accepted or stored here.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { key: string } },
) {
  const consequence = 'Unable to record sync receipt';
  return managerRequest(request, {
    permission: 'create_sessions', consequence,
    operation: 'sync receipt', cause: 'internal error occurred',
    logCause: 'receipt validation or persistence failed',
  }, async token => {
    const key = managerSessionKey(params.key, `${consequence}: external key validation`);
    if ('response' in key) return key.response;
    const { externalKey } = key;
    const parsed = receiptSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: `${consequence}: request validation - invalid receipt metadata`, code: 'VALIDATION_ERROR', details: parsed.error.flatten() }, { status: 400 });
    const [session] = await db.select({ id: sessions.id, topicId: sessions.topicId }).from(sessions).where(eq(sessions.externalKey, externalKey)).limit(1);
    if (!session || !coversSession(token, session.id, session.topicId)) {
      return NextResponse.json({ error: `${consequence}: session lookup - session not found`, code: 'NOT_FOUND' }, { status: 404 });
    }
    const body = parsed.data;
    const receipt = await upsertSyncReceipt({
      sessionId: session.id,
      sourceKey: externalKey,
      provider: body.provider,
      deviceId: body.device_id,
      sourceFingerprint: body.source_fingerprint,
      sourceUpdatedAt: body.source_updated_at ? new Date(body.source_updated_at) : null,
      cursor: body.cursor,
      state: body.state as SyncState,
      lastError: body.last_error,
      deploymentVersion: body.deployment_version,
    });
    return NextResponse.json({ ok: true, session_id: session.id, sync: syncReceiptJson(receipt) });
  });
}
