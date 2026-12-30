import { visibleSessionsFilter } from '@/lib/session-access';
import { NextResponse, NextRequest } from 'next/server';
import { desc, eq, and, inArray, or, sql, type SQL } from 'drizzle-orm';
import { authenticateUi } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { events, sessions } from '@/lib/schema';
import { routeFailure } from '@/lib/route-error';

export const dynamic = 'force-dynamic';

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_PAGE = 1000;

/**
 * The instance-wide activity log: `GET /api/v1/events` with the admin token.
 *
 * Every write path already records an event — a session created, messages
 * appended, a token minted or revoked — but until now nothing read them back,
 * so the table grew and answered no questions. A per-session view exists at
 * `/sessions/:id/events`; this is the same data across the whole instance,
 * which is what "what has this server been doing" actually needs.
 *
 * Deliberately not a request log. On serverless each instance would keep its
 * own in-memory buffer and the result would be a partial, confusing picture;
 * these events are in Postgres, so every reader sees the same history.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) {
      return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });
    }

    const params = request.nextUrl.searchParams;
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(Number(params.get('limit'))) || DEFAULT_LIMIT));
    const page = Math.min(MAX_PAGE, Math.max(1, Math.trunc(Number(params.get('page'))) || 1));
    const search = (params.get('q') || '').trim().slice(0, 120);
    const offset = (page - 1) * limit;

    const filters: SQL[] = [];
    if (!auth.actor.isAdmin) filters.push(inArray(events.sessionId, db.select({id: sessions.id}).from(sessions).where(visibleSessionsFilter(auth.actor))));
    const action = params.get('action');
    if (action) filters.push(eq(events.action, action));
    const actor = params.get('actor');
    if (actor) filters.push(eq(events.actor, actor));
    const sessionId = params.get('session_id');
    if (sessionId) filters.push(eq(events.sessionId, sessionId));
    if (search) {
      filters.push(or(
        sql`strpos(lower(${events.action}), lower(${search})) > 0`,
        sql`strpos(lower(${events.actor}), lower(${search})) > 0`,
        sql`strpos(lower(${events.detailsJson}::text), lower(${search})) > 0`,
        sql`strpos(lower(${events.sessionId}), lower(${search})) > 0`,
        sql`strpos(lower(${sessions.title}), lower(${search})) > 0`,
      )!);
    }

    const rows = await db
      .select({
        id: events.id,
        action: events.action,
        actor: events.actor,
        sessionId: events.sessionId,
        topicId: events.topicId,
        details: events.detailsJson,
        detailsText: search ? sql<string | null>`${events.detailsJson}::text` : sql<null>`NULL`,
        createdAt: events.createdAt,
        sessionTitle: sessions.title,
      })
      .from(events)
      .leftJoin(sessions, eq(events.sessionId, sessions.id))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(events.createdAt), desc(events.id))
      .limit(limit + 1)
      .offset(offset);

    const hasMore = rows.length > limit;
    const visibleRows = rows.slice(0, limit);

    return NextResponse.json({
      events: visibleRows.map((row) => ({
        id: row.id,
        action: row.action,
        actor: row.actor,
        session_id: row.sessionId,
        session_title: row.sessionTitle,
        topic_id: row.topicId,
        details: row.details ?? {},
        ...(search ? { details_text: row.detailsText } : {}),
        created_at: row.createdAt,
      })),
      limit,
      page,
      query: search,
      has_more: hasMore && page < MAX_PAGE,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return routeFailure(error, 'Unable to read the activity log', 'admin diagnostics / event query',
      'internal error occurred',
      'token verification or the event query failed');
  }
}
