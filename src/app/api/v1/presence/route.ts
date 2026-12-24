import { visibleTasksFilter } from '@/lib/board-access';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { visibleSessionsFilter } from '@/lib/session-access';
import { db } from '@/lib/db';
import { sessionHealthRevisions, sessionPresence, sessions, syncReceipts, tasks } from '@/lib/schema';
import { readSiteSettings } from '@/lib/site-settings';
import { presenceLights } from '@/lib/presence';

export const dynamic = 'force-dynamic';

// A session may upload before its first heartbeat, or after its last one.
// Fingerprint the visible catalog independently of reporter count and activity.
function revision(rows: Map<string, readonly unknown[]>) {
  const ordered = Array.from(rows.keys()).sort().map(id => [id, ...rows.get(id)!]);
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  const [settings, rows, parents] = await Promise.all([readSiteSettings(), db
    .select({
      id: sessions.id,
      taskId: sessions.taskId,
      updated: sessions.updatedAt,
      lastMessage: sessions.lastMessageAt,
      generation: sessionHealthRevisions.generation,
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
    .leftJoin(sessionHealthRevisions, eq(sessions.id, sessionHealthRevisions.sessionId))
    .leftJoin(sessionPresence, eq(sessions.id, sessionPresence.sessionId))
    .leftJoin(syncReceipts, eq(syncReceipts.sessionId, sessions.id))
    .where(visibleSessionsFilter(auth.actor)),
    db.select({ id: tasks.id, parentId: tasks.parentId, updated: tasks.updatedAt }).from(tasks)
      .where(visibleTasksFilter(auth.actor))]);
  const sessionRevision = revision(new Map(rows.map(row =>
    [row.id, [row.taskId, row.updated.getTime(), row.lastMessage?.getTime(), row.generation]])));
  const taskRevision = revision(new Map(parents.map(task =>
    [task.id, [task.parentId, task.updated.getTime()]])));
  const lights = presenceLights(rows.flatMap(row => !row.state || !row.seenAt ? [] : [{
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
  }]), parents, Date.now(), settings);
  return NextResponse.json(lights, {
    headers: {
      'Cache-Control': 'private, no-store',
      'X-PCP-Sessions-Revision': sessionRevision,
      'X-PCP-Tasks-Revision': taskRevision,
    },
  });
}
