import { and, count, eq, getTableColumns } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { createId } from '@/lib/auth';
import { visibleTopicsFilter } from '@/lib/board-access';
import { db } from '@/lib/db';
import { DEFAULT_TOPIC_TITLE, generateUniqueTitle } from '@/lib/naming';
import { validationError } from '@/lib/route-error';
import { events, sessions, topics } from '@/lib/schema';
import { visibleSessionsFilter } from '@/lib/session-access';
import { humanEvent } from '@/lib/ui-event';
import { uiRequest } from '@/lib/ui-route';
import { createTopicSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return uiRequest(request, {
    access: 'signed-in', consequence: 'Unable to list topics',
    moduleProcess: 'topic administration / topic list query', cause: 'topic or session count query failed',
  }, async ({ actor }) => {
    // Filter the join so an owned topic with no visible sessions still counts as zero.
    const rows = await db.select({ ...getTableColumns(topics), session_count: count(sessions.id) }).from(topics)
      .leftJoin(sessions, and(eq(sessions.topicId, topics.id), visibleSessionsFilter(actor)))
      .where(visibleTopicsFilter(actor)).groupBy(topics.id).orderBy(topics.createdAt);
    return NextResponse.json({ topics: rows });
  });
}

export async function POST(request: NextRequest) {
  const consequence = 'Unable to create topic';
  return uiRequest(request, {
    access: 'signed-in', consequence, moduleProcess: 'topic administration / create topic transaction',
    cause: 'duplicate lookup, topic insert, or audit event insert failed',
  }, async ({ actor }) => {
    const parsed = createTopicSchema.safeParse(await request.json());
    if (!parsed.success) return validationError(consequence, 'topic administration / request validation', parsed.error.errors);

    const existing = await db.select({ title: topics.title }).from(topics);
    const title = generateUniqueTitle(parsed.data.title, existing.map(topic => topic.title), DEFAULT_TOPIC_TITLE);
    const description = parsed.data.description || null;
    const topicId = createId('topic');
    await db.insert(topics).values({
      id: topicId, ownerUserId: actor.kind === 'user' ? actor.userId : null,
      title, description, archived: false, createdAt: new Date(), updatedAt: new Date(),
    });
    await db.insert(events).values(humanEvent({ topicId }, 'topic.created', { title, topic_id: topicId }));
    return NextResponse.json({
      success: true, id: topicId, title, description, archived: false, created_at: new Date().toISOString(),
    });
  });
}
