import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { sessions, sessionWriterLocks } from './schema';

export const SESSION_WRITER_LEASE_MS = 65_000;
export type LifecycleTx = Tx;
export class LifecycleError extends Error {
  constructor(public code: string, public status = 409) {
    super(`Unable to synchronize session: session lifecycle / authorization - ${code}`);
  }
}
export async function lockSession(tx: LifecycleTx, id: string) {
  const [row] = await tx.select().from(sessions).where(eq(sessions.id, id)).for('update');
  if (!row) throw new LifecycleError('SESSION_NOT_FOUND', 404);
  return row;
}

/** Serialize acquisition against transcript writes, including the first lease. */
export async function acquireInTransaction(tx: LifecycleTx, sessionId: string, runId: string, ownerKey: string) {
  await lockSession(tx, sessionId);
  const [clock] = await tx.execute<{now: Date}>(sql`SELECT clock_timestamp() AS now`);
  const now = new Date(clock.now);
  const [retired] = await tx.execute(sql`SELECT 1 FROM session_writer_runs WHERE session_id=${sessionId} AND run_id=${runId} AND owner_key=${ownerKey} AND ended_at IS NOT NULL`);
  if (retired) throw new LifecycleError('SESSION_RUN_ENDED');
  const [current] = await tx.select().from(sessionWriterLocks).where(eq(sessionWriterLocks.sessionId, sessionId));
  const same = current?.runId === runId && current?.ownerKey === ownerKey;
  if (current && current.expiresAt > now && !same) throw new LifecycleError('SESSION_LOCKED');
  if (current && !same) await tx.execute(sql`UPDATE session_writer_runs SET ended_at=clock_timestamp() WHERE session_id=${sessionId} AND run_id=${current.runId} AND owner_key=${current.ownerKey}`);
  const expiresAt = new Date(now.getTime() + SESSION_WRITER_LEASE_MS);
  await tx.execute(sql`INSERT INTO session_writer_runs(session_id,run_id,owner_key) VALUES (${sessionId},${runId},${ownerKey}) ON CONFLICT DO NOTHING`);
  await tx.insert(sessionWriterLocks).values({sessionId,runId,ownerKey,acquiredAt:now,heartbeatAt:now,expiresAt})
    .onConflictDoUpdate({target:sessionWriterLocks.sessionId,set:{runId,ownerKey,heartbeatAt:now,expiresAt}});
  return {run_id:runId, expires_at:expiresAt};
}

/** No lease on an old session permits legacy sync; a managed session always requires its active run. */
export async function verifySessionWriterLock(tx: LifecycleTx, sessionId: string, runId: string | undefined, ownerKey: string) {
  await lockSession(tx, sessionId);
  const [current] = await tx.select().from(sessionWriterLocks).where(eq(sessionWriterLocks.sessionId,sessionId));
  if (!current && !runId) return;
  const [valid] = await tx.execute(sql`SELECT 1 FROM session_writer_locks WHERE session_id=${sessionId} AND run_id=${runId ?? ''} AND owner_key=${ownerKey} AND expires_at > clock_timestamp()`);
  if (!valid) throw new LifecycleError('SESSION_LOCK_REQUIRED');
  await tx.execute(sql`SELECT set_config('pcp.writer_run',${runId!},true), set_config('pcp.writer_owner',${ownerKey},true)`);
}
export async function heartbeatSessionWriterLock(tx: LifecycleTx, sessionId: string, runId: string, ownerKey: string) {
  await verifySessionWriterLock(tx,sessionId,runId,ownerKey);
  const [row] = await tx.update(sessionWriterLocks).set({heartbeatAt:sql`clock_timestamp()`,expiresAt:sql`clock_timestamp() + interval '65 seconds'`})
    .where(eq(sessionWriterLocks.sessionId,sessionId)).returning();
  return {run_id:runId,expires_at:row.expiresAt};
}
export async function releaseSessionWriterLock(tx: LifecycleTx, sessionId: string, runId: string, ownerKey: string) {
  await lockSession(tx,sessionId);
  await tx.update(sessionWriterLocks).set({expiresAt:sql`clock_timestamp()`}).where(and(eq(sessionWriterLocks.sessionId,sessionId),eq(sessionWriterLocks.runId,runId),eq(sessionWriterLocks.ownerKey,ownerKey)));
  await tx.execute(sql`UPDATE session_writer_runs SET ended_at=clock_timestamp() WHERE session_id=${sessionId} AND run_id=${runId} AND owner_key=${ownerKey}`);
}
