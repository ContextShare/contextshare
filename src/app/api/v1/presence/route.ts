import { visibleTasksFilter } from '@/lib/board-access';
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { visibleSessionsFilter } from '@/lib/session-access';
import { db } from '@/lib/db';
import { sessionPresence, sessions, syncReceipts, tasks } from '@/lib/schema';
import { readSiteSettings } from '@/lib/site-settings';
import { presenceLights } from '@/lib/presence';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  const [settings, rows] = await Promise.all([readSiteSettings(), db
    .select({
      id: sessions.id,
      taskId: sessions.taskId,
      state: sessionPresence.state,
      activity: sessionPresence.activity,
      seenAt: sessionPresence.seenAt,
      syncState: syncReceipts.state,
      syncCursor: syncReceipts.cursor,
      syncConfirmedAt: syncReceipts.confirmedAt,
      syncAttemptedAt: syncReceipts.attemptedAt,
      syncLastError: syncReceipts.lastError,
    })
    .from(sessions)
    .innerJoin(sessionPresence, eq(sessions.id, sessionPresence.sessionId))
    .leftJoin(syncReceipts, eq(syncReceipts.sessionId, sessions.id))
    .where(visibleSessionsFilter(auth.actor))]);
  const parents =
    rows.length
      ? await db.select({ id: tasks.id, parentId: tasks.parentId }).from(tasks).where(visibleTasksFilter(auth.actor))
      : [];
  const lights = presenceLights(rows.map(row => ({
    id: row.id,
    taskId: row.taskId,
    state: row.state,
    seenAt: row.seenAt,
    activity: row.activity,
    sync: {
      state: (row.syncState as 'synced' | 'queued' | 'failed' | 'conflict' | 'never' | null) ?? 'never',
      cursor: row.syncCursor ?? 0,
      confirmedAt: row.syncConfirmedAt?.getTime() ?? null,
      attemptedAt: row.syncAttemptedAt?.getTime() ?? null,
      lastError: row.syncLastError,
    },
  })), parents, Date.now(), settings);
  return NextResponse.json(lights, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
