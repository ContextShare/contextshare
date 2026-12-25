import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { invalid, personal, validCursor } from '@/lib/notifications/access';
import { eventBody, inboxTitle, labels, safeText, visibleEvent } from '@/lib/notifications/events';
import type { NotificationHistoryGroup, NotificationHistoryRow } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';

const columns = sql`n.id::text AS id, n.kind, n.object_id, n.status, n.title, n.body, n.detail, n.attempt,
  n.created_at, n.device_id, n.device_nickname, n.provider, n.event_id::text AS event_id, n.event_at`;

function sanitize(row: NotificationHistoryRow) {
  if (row.provider === 'web') {
    return {...row, title:labels.get(row.kind) ?? 'Notification', body:eventBody(row.kind,row.body)};
  }
  // Older Bark rows predate redaction at dispatch. Never expose a raw legacy
  // task/session title or provider error through a delivery history response.
  return {
    ...row, title: safeText(row.title), body: safeText(row.body),
    detail: row.detail ? safeText(row.detail) : null, device_nickname: safeText(row.device_nickname),
  };
}

export function GET(request: NextRequest) {
  return personal(request, async ({ id, tx }) => {
    const query = request.nextUrl.searchParams;
    const limit = Number(query.get('limit') ?? 20);
    const before = query.get('before');
    const device = query.get('device_id');
    const grouping = query.get('group_by');
    if ([...query.keys()].some(key => !['before','limit','group_by','device_id'].includes(key) || query.getAll(key).length > 1)
      || !Number.isInteger(limit) || limit < 1 || limit > 50
      || (before !== null && !validCursor(before)) || (grouping !== null && grouping !== 'event')
      || (device !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(device))) return invalid();

    const owned = sql`n.user_id = ${id} ${device ? sql`AND n.device_id = ${device}` : sql``} AND (${visibleEvent()})`;
    if (grouping === 'event') {
      // Keep an unsent event visible while the worker is unavailable. A retry
      // already has an attempt in history, so it does not need a pending row.
      // Read inbox, pending and final attempts in one snapshot. Inbox rows
      // already record delivery, so no duplicate history record is needed.
      const inbox = sql`n.user_id=${id} AND ${!device || device === 'web'} AND (${visibleEvent()})`;
      const cursor = before ? sql`AND n.event_id < ${before}::bigint` : sql``;
      const rows = await tx.execute<NotificationHistoryRow>(sql`
        WITH pending AS MATERIALIZED (
          SELECT n.*, p.provider FROM notification_deliveries n
          JOIN notification_settings p ON p.user_id=n.user_id AND p.id=n.device_id
          WHERE ${owned} ${cursor} AND NOT EXISTS (
            SELECT FROM notification_history h WHERE h.user_id=n.user_id
              AND h.event_id=n.event_id AND h.device_id=n.device_id)
        ), picked AS (
          (SELECT DISTINCT n.event_id FROM notification_history n WHERE ${owned} ${cursor}
            ORDER BY n.event_id DESC LIMIT ${limit + 1})
          UNION (SELECT n.event_id FROM notification_inbox n WHERE ${inbox} ${cursor}
            ORDER BY n.event_id DESC LIMIT ${limit + 1})
          UNION SELECT event_id FROM pending ORDER BY event_id DESC LIMIT ${limit + 1}
        ), attempts AS (
          SELECT ${columns}, n.event_id AS sort_event, n.id AS sort_id
          FROM picked JOIN notification_history n USING(event_id) WHERE ${owned}
          UNION ALL
          SELECT 'queued-' || n.id::text, n.kind, n.object_id, 'queued', '', '', NULL, 0,
            n.created_at, n.device_id, n.device_nickname, n.provider, n.event_id::text, n.created_at,
            n.event_id, n.id
          FROM picked JOIN pending n USING(event_id)
          UNION ALL
          SELECT 'web-' || n.event_id::text,n.kind,n.object_id,'sent','',COALESCE(${inboxTitle()},''),NULL,1,
            n.created_at,'web','In-app','web',n.event_id::text,n.created_at,n.event_id,0
          FROM picked JOIN notification_inbox n USING(event_id) WHERE ${inbox}
        ) SELECT id,kind,object_id,status,title,body,detail,attempt,created_at,device_id,device_nickname,
            provider,event_id,event_at
          FROM attempts ORDER BY sort_event DESC, sort_id DESC`);
      const groups = new Map<string, NotificationHistoryGroup>();
      for (const entry of rows) {
        const row = sanitize(entry);
        const group = groups.get(row.event_id);
        if (group) group.attempts.push(row);
        else groups.set(row.event_id, { event_id: row.event_id, event_at: row.event_at, attempts: [row] });
      }
      const history = [...groups.values()].slice(0, limit);
      return NextResponse.json({ history, next_cursor: groups.size > limit ? history.at(-1)?.event_id : null });
    }

    // The original flat endpoint uses history row IDs as its cursors.
    const rows = await tx.execute<NotificationHistoryRow>(sql`
      SELECT ${columns} FROM notification_history n WHERE ${owned}
        ${before ? sql`AND n.id < ${before}::bigint` : sql``}
      ORDER BY n.id DESC LIMIT ${limit + 1}`);
    const history = rows.slice(0, limit).map(sanitize);
    return NextResponse.json({ history, next_cursor: rows.length > limit ? history.at(-1)?.id : null });
  });
}
