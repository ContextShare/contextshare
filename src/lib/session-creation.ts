import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { createId } from './auth';
import { authorizeTopic } from './board-access';
import { db } from './db';
import { routeFailure } from './route-error';
import { events, topics } from './schema';
import { insertNamedSession } from './session-store';
import { ensureTaskForSession } from './task-store';
import { authenticateUi, authErrorResponse } from './ui-auth';
import { createSessionSchema } from './validations';

/** The legacy topic route authorizes its path before parsing JSON, ignores
 * body overrides for topic and mode, and reports the path topic in its audit. */
export async function createUiSession(request: NextRequest, pathTopic?: string) {
  const consequence = 'Unable to create session';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const { actor } = auth;
    if (pathTopic !== undefined) {
      const denied = await authorizeTopic(actor, pathTopic, 'Unable to create session in topic');
      if (denied) return authErrorResponse(denied);
    }
    const body = pathTopic === undefined ? await request.json().catch(() => ({})) : await request.json();
    const parsed = createSessionSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({
      error: 'Unable to create session: session administration / request validation - invalid request body',
      code: 'VALIDATION_ERROR', details: parsed.error.errors,
    }, { status: 400 });

    const topicId = pathTopic ?? parsed.data.topic_id ?? null;
    if (topicId !== null) {
      if (pathTopic === undefined) {
        const denied = await authorizeTopic(actor, topicId, consequence);
        if (denied) return NextResponse.json(denied, { status: denied.status });
      }
      const [topic] = await db.select({ archived: topics.archived }).from(topics).where(eq(topics.id, topicId));
      if (!topic || topic.archived) return NextResponse.json({
        error: 'Unable to create session: session administration / topic lookup - topic not found' +
          (pathTopic === undefined ? ' or archived' : ''),
        code: 'NOT_FOUND',
      }, { status: 404 });
    }

    const sessionId = createId('ses');
    const ownerUserId = actor.kind === 'user' ? actor.userId : null;
    const title = await insertNamedSession({
      id: sessionId, topicId, title: parsed.data.title, ownerUserId,
      sessionClass: actor.kind === 'user' ? 'trusted' : 'unattributed',
      ...(pathTopic === undefined && { mode: parsed.data.mode ?? 'wild' }),
      archived: false, createdAt: new Date(), updatedAt: new Date(), lastMessageAt: null,
    });
    const task = await ensureTaskForSession(sessionId, title, topicId, null, 'human');
    const finalTopic = pathTopic ?? task.topicId;
    await db.insert(events).values({
      id: createId('evt'), sessionId, topicId: finalTopic, action: 'session.created', actor: 'human',
      detailsJson: { title, session_id: sessionId, ...(pathTopic === undefined && { topic_id: finalTopic }) },
      createdAt: new Date(),
    });
    return NextResponse.json({
      success: true, id: sessionId, topic_id: finalTopic, title, archived: false,
      created_at: new Date().toISOString(), last_message_at: null,
    });
  } catch (error) {
    return routeFailure(error, consequence, 'session administration / create session transaction',
      'topic lookup, session insert, or audit event insert failed');
  }
}
