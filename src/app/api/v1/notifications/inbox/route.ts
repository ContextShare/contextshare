import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { failure, invalid, personal, success, validCursor } from '@/lib/notifications/access';
import { eventBody, labels, localLink, visibleEvent } from '@/lib/notifications/events';
import type { NotificationEvent, NotificationInbox } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';
const change = z.union([
  z.object({all:z.literal(true)}).strict(),
  z.object({id:z.string().refine(validCursor), read:z.boolean()}).strict(),
]);
type PageRow = {
  id:string|null; kind:NotificationEvent; object_id:string; unread:number;
  created_at:string; read_at:string|null; object_title:string|null;
};

export function GET(request:NextRequest) {
  return personal(request,async ({id,tx}) => {
    const query = request.nextUrl.searchParams;
    const before = query.get('before');
    const limit = Number(query.get('limit') ?? 20);
    if ([...query.keys()].some(k => !['before','limit'].includes(k) || query.getAll(k).length > 1)
      || !Number.isInteger(limit) || limit < 1 || limit > 50
      || (before !== null && !validCursor(before))) return invalid();
    // Page and count refer to the same snapshot, including an empty last page.
    const rows = await tx.execute<PageRow>(sql`
      SELECT total.unread,page.event_id::text AS id,page.kind,page.object_id,page.created_at,page.read_at,
        CASE WHEN page.kind='pcp.upgraded' THEN page.object_id
        WHEN page.kind LIKE 'task.%' THEN
          (SELECT title FROM tasks WHERE id=page.object_id AND owner_user_id=${id})
        WHEN page.kind LIKE 'session.%' THEN
          (SELECT title FROM sessions WHERE id=page.object_id AND owner_user_id=${id})
        END AS object_title
      FROM (SELECT count(*)::int AS unread FROM notification_inbox n
        WHERE n.user_id=${id} AND n.read_at IS NULL AND (${visibleEvent()})) total
      LEFT JOIN (SELECT event_id,kind,object_id,created_at,read_at FROM notification_inbox n
        WHERE n.user_id=${id} AND (${visibleEvent()})
          ${before ? sql`AND event_id<${before}::bigint` : sql``}
        ORDER BY event_id DESC LIMIT ${limit + 1}) page ON true
      ORDER BY page.event_id DESC`);
    const items = rows.slice(0,limit).flatMap(row => row.id ? [{
      id:row.id, kind:row.kind, title:labels.get(row.kind) ?? 'Notification',
      body:eventBody(row.kind,row.object_title), href:localLink(row.kind,row.object_id),
      created_at:new Date(row.created_at).toISOString(), read_at:row.read_at ? new Date(row.read_at).toISOString() : null,
    }] : []);
    const inbox:NotificationInbox = {
      items, unread:rows[0]?.unread ?? 0, next_cursor:rows.length > limit ? items.at(-1)?.id ?? null : null,
    };
    return NextResponse.json(inbox);
  });
}

export function PATCH(request:NextRequest) {
  return personal(request,async ({id,tx,body}) => {
    const parsed = change.safeParse(body);
    if (!parsed.success) return invalid();
    const value = parsed.data;
    if ('all' in value) {
      await tx.execute(sql`UPDATE notification_inbox n SET read_at=clock_timestamp()
        WHERE n.user_id=${id} AND n.read_at IS NULL AND (${visibleEvent()})`);
    } else {
      const [row] = await tx.execute(sql`UPDATE notification_inbox n
        SET read_at=${value.read ? sql`coalesce(read_at,clock_timestamp())` : sql`NULL`}
        WHERE n.user_id=${id} AND n.event_id=${value.id}::bigint AND (${visibleEvent()}) RETURNING event_id`);
      if (!row) return failure('NOT_FOUND','Notification unavailable.',404);
    }
    return success();
  });
}
