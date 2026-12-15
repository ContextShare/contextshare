import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { messages, syncReceipts } from '@/lib/schema';
import type { LifecycleTx } from './session-writer-lock';

export const SYNC_STATES = ['synced', 'queued', 'failed', 'conflict', 'never'] as const;
export type SyncState = typeof SYNC_STATES[number];

/** Preserve the handoff digest format and property order. Input rows are in
 * ascending message ordinal order, including when imported aliases are used. */
export function syncSnapshotHash(rows: {role: string; content: string; ordinal: number}[]) {
  const digest = createHash('sha256').update('[');
  for (const [i, {role, content, ordinal}] of rows.entries()) {
    if (i) digest.update(',');
    digest.update(JSON.stringify({role, content, ordinal}));
  }
  return digest.update(']').digest('hex');
}

/** Called under the session lock. A human edit or deletion can leave the
 * original fingerprint in the receipt. Never pass transcript text to a caller. */
export async function currentSnapshotHash(tx: LifecycleTx, sessionId: string) {
  const snapshot = await tx.select({role: messages.role, content: messages.content, ordinal: messages.ordinal})
    .from(messages).where(eq(messages.sessionId, sessionId)).orderBy(asc(messages.ordinal)).for('share');
  return syncSnapshotHash(snapshot);
}

export async function upsertSyncReceipt(input: {
  snapshotHash?: string | null;
  statsWriter?: {instanceId: string; runId: string};
  sessionId: string;
  sourceKey: string;
  provider: string;
  deviceId?: string | null;
  sourceFingerprint?: string | null;
  sourceUpdatedAt?: Date | null;
  cursor?: number;
  state: SyncState;
  lastError?: string | null;
  deploymentVersion?: string | null;
  now?: Date;
}, executor: Pick<typeof db, 'insert'> = db) {
  const now = input.now ?? new Date();
  const confirmedAt = input.state === 'synced' ? now : null;
  const writer = {
    statsInstanceId: input.statsWriter?.instanceId ?? null,
    statsRunId: input.statsWriter?.runId ?? null,
  };
  const [row] = await executor.insert(syncReceipts).values({
    ...writer,
    sessionId: input.sessionId,
    snapshotHash: input.snapshotHash ?? null,
    sourceKey: input.sourceKey,
    provider: input.provider,
    deviceId: input.deviceId ?? null,
    sourceFingerprint: input.sourceFingerprint ?? null,
    sourceUpdatedAt: input.sourceUpdatedAt ?? null,
    cursor: input.cursor ?? 0,
    state: input.state,
    lastError: input.lastError ?? null,
    attemptedAt: now,
    confirmedAt,
    deploymentVersion: input.deploymentVersion ?? null,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: syncReceipts.sessionId,
    set: {
      ...writer,
      snapshotHash: input.snapshotHash ?? null,
      sourceKey: input.sourceKey,
      provider: input.provider,
      deviceId: input.deviceId ?? null,
      sourceFingerprint: input.sourceFingerprint ?? null,
      sourceUpdatedAt: input.sourceUpdatedAt ?? null,
      cursor: input.cursor ?? 0,
      state: input.state,
      lastError: input.lastError ?? null,
      attemptedAt: now,
      confirmedAt,
      deploymentVersion: input.deploymentVersion ?? null,
      updatedAt: now,
    },
  }).returning();
  return row;
}

export function syncReceiptJson(row: typeof syncReceipts.$inferSelect | null | undefined) {
  if (!row) return { state: 'never' as const, cursor: 0, confirmed_at: null, attempted_at: null, last_error: null };
  return {
    state: row.state as SyncState,
    provider: row.provider,
    device_id: row.deviceId,
    source_fingerprint: row.sourceFingerprint,
    source_updated_at: row.sourceUpdatedAt,
    cursor: row.cursor,
    attempted_at: row.attemptedAt,
    confirmed_at: row.confirmedAt,
    last_error: row.lastError,
    deployment_version: row.deploymentVersion,
  };
}
