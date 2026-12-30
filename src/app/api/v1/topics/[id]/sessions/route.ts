import { authorizeTopic } from '@/lib/board-access';
import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { topics, sessions } from '@/lib/schema';
import { createUiSession } from '@/lib/session-creation';
import { routeFailure } from '@/lib/route-error';
import { and, desc, eq } from 'drizzle-orm';
import { visibleSessionsFilter } from '@/lib/session-access';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const denied = await authorizeTopic(authResult.actor, params.id, 'Unable to list sessions');
    if (denied) return authErrorResponse(denied);
    const [topic] = await db.select().from(topics).where(eq(topics.id, params.id));

    if (!topic) {
      return NextResponse.json(
        {
          error: 'Unable to list sessions: session administration / topic lookup - topic not found',
          code: 'NOT_FOUND',
        },
        { status: 404 },
      );
    }

    const topicSessions = await db
      .select({
        id: sessions.id,
        topic_id: sessions.topicId,
        title: sessions.title,
        archived: sessions.archived,
        created_at: sessions.createdAt,
        updated_at: sessions.updatedAt,
        last_message_at: sessions.lastMessageAt,
      })
      .from(sessions)
      .where(and(eq(sessions.topicId, params.id), visibleSessionsFilter(authResult.actor)))
      .orderBy(desc(sessions.lastMessageAt), desc(sessions.createdAt));

    return NextResponse.json({ sessions: topicSessions });
  } catch (error) {
    return routeFailure(error, 'Unable to list sessions', 'session administration / list sessions query',
      'topic lookup or session list query failed');
  }
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return createUiSession(request, params.id);
}
