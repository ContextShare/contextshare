import { and, desc, eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { authorizeTopic } from '@/lib/board-access';
import { db } from '@/lib/db';
import { sessions, topics } from '@/lib/schema';
import { visibleSessionsFilter } from '@/lib/session-access';
import { createUiSession } from '@/lib/session-creation';
import { uiRequest } from '@/lib/ui-route';

export const dynamic = 'force-dynamic';

type Context = { params: { id: string } };

export async function GET(request: NextRequest, { params }: Context) {
  const consequence = 'Unable to list sessions';
  return uiRequest(request, {
    access: actor => authorizeTopic(actor, params.id, consequence),
    consequence, moduleProcess: 'session administration / list sessions query',
    cause: 'topic lookup or session list query failed',
  }, async ({ actor }) => {
    const [topic] = await db.select().from(topics).where(eq(topics.id, params.id));
    if (!topic) return NextResponse.json({
      error: `${consequence}: session administration / topic lookup - topic not found`, code: 'NOT_FOUND',
    }, { status: 404 });

    const rows = await db.select({
      id: sessions.id, topic_id: sessions.topicId, title: sessions.title, archived: sessions.archived,
      created_at: sessions.createdAt, updated_at: sessions.updatedAt, last_message_at: sessions.lastMessageAt,
    }).from(sessions)
      .where(and(eq(sessions.topicId, params.id), visibleSessionsFilter(actor)))
      .orderBy(desc(sessions.lastMessageAt), desc(sessions.createdAt));
    return NextResponse.json({ sessions: rows });
  });
}

export async function POST(request: NextRequest, { params }: Context) {
  return createUiSession(request, params.id);
}
