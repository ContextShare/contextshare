import { visibleTopicsFilter } from '@/lib/board-access';
import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { topics, sessions, events } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { routeFailure } from '@/lib/route-error';
import { createTopicSchema } from '@/lib/validations';
import { DEFAULT_TOPIC_TITLE, generateUniqueTitle } from '@/lib/naming';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { visibleSessionsFilter } from '@/lib/session-access';

export const dynamic = 'force-dynamic';




export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    // Non-admins only see topics that contain a session visible to them, and
    // counts only include those sessions.
    const visible = visibleSessionsFilter(authResult.actor);
    const allTopics = await db.select().from(topics).where(visibleTopicsFilter(authResult.actor)).orderBy(topics.createdAt);

    // Add session count to each topic
    const topicsWithCount = await Promise.all(
      allTopics.map(async (topic) => {
        const [result] = await db
          .select({ count: sql<number>`count(${sessions.id})` })
          .from(sessions)
          .where(and(eq(sessions.topicId, topic.id), visible));
        const count = result?.count ? Number(result.count) : 0;
        return { ...topic, session_count: count };
      })
    );

    return NextResponse.json({ topics: topicsWithCount });
  } catch (error) {
    return routeFailure(error, 'Unable to list topics', 'topic administration / topic list query',
      'topic or session count query failed');
  }
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const body = await request.json();
    const validation = createTopicSchema.safeParse(body);
    
    if (!validation.success) {
      return NextResponse.json(
        {
          error: 'Unable to create topic: topic administration / request validation - invalid request body',
          code: 'VALIDATION_ERROR',
          details: validation.error.errors
        },
        { status: 400 }
      );
    }

    const { title: requestedTitle, description } = validation.data;

    // Auto-name and auto-suffix instead of blocking on duplicates so a human can
    // click "New Topic" without pausing to name it.
    const existingTopics = await db.select({ title: topics.title }).from(topics);
    const title = generateUniqueTitle(
      requestedTitle,
      existingTopics.map((topic) => topic.title),
      DEFAULT_TOPIC_TITLE,
    );

    const topicId = createId('topic');
    
    await db.insert(topics).values({
      id: topicId,
      ownerUserId: authResult.actor.kind === 'user' ? authResult.actor.userId : null,
      title,
      description: description || null,
      archived: false,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    await db.insert(events).values({
      id: createId('evt'),
      topicId: topicId,
      action: 'topic.created',
      actor: 'human',
      detailsJson: { title, topic_id: topicId },
      createdAt: new Date()
    });

    return NextResponse.json({
      success: true,
      id: topicId,
      title,
      description: description || null,
      archived: false,
      created_at: new Date().toISOString()
    });
  } catch (error) {
    return routeFailure(error, 'Unable to create topic', 'topic administration / create topic transaction',
      'duplicate lookup, topic insert, or audit event insert failed');
  }
}
