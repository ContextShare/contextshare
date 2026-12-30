import { NextResponse, NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { events, sessions } from '@/lib/schema';
import { sessionRequest } from '@/lib/session-route';
import { desc, eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to get events', access: 'Unable to list session events',
    moduleProcess: 'session review / event list query',
    cause: 'session lookup or event query failed',
  }, async () => {
    // Verify session exists
    const [session] = await db.select().from(sessions).where(eq(sessions.id, params.id));

    if (!session) {
      return NextResponse.json(
        { error: 'Unable to get events: session review / session lookup - session not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    const query = request.nextUrl.searchParams;
    const page = Number(query.get('page') ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 1000000) {
      return NextResponse.json({error:'Invalid page'}, {status:400});
    }
    const size = 10;
    const history = db
      .select()
      .from(events)
      .where(eq(events.sessionId, params.id))
      .orderBy(desc(events.createdAt),desc(events.id));
    const headers = {'Cache-Control':'private, no-store'};
    if (!query.has('page')) return NextResponse.json({events:await history},{headers});
    const rows = await history.offset((page-1)*size).limit(size+1);
    return NextResponse.json({events:rows.slice(0,size).map(({id,action,actor,createdAt})=>({id,action,actor,createdAt})),
      page, hasMore:rows.length>size},{headers});
  });
}
