import { authorizeTopic } from '@/lib/board-access';
import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { visibleSessionsFilter } from '@/lib/session-access';
import { chatGPTResumeUrl } from '@/lib/chatgpt-session';
import { db } from '@/lib/db';
import { topics, sessions, events, sessionHealthRevisions, sessionSpawns } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { logError } from '@/lib/logging';
import { createSessionSchema } from '@/lib/validations';
import { insertNamedSession } from '@/lib/session-store';
import { ensureTaskForSession } from '@/lib/task-store';
import { desc, eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

/**
 * List sessions visible to the caller: every session for admins (including
 * uncategorized ones), otherwise only owned or principal-linked sessions.
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }

    const allSessions = await db
      .select({
        id: sessions.id,
        parent_session_id: sessionSpawns.parentId,
        topic_id: sessions.topicId,
        task_id: sessions.taskId,
        project_id: sessions.projectId,
        device_id: sessions.deviceId,
        agent_name: sessions.agentName,
        resume_url: chatGPTResumeUrl(authResult.actor),
        title: sessions.title,
        public: sessions.public,
        mode: sessions.mode,
        archived: sessions.archived,
        created_at: sessions.createdAt,
        updated_at: sessions.updatedAt,
        last_message_at: sessions.lastMessageAt,
        review_generation: sessionHealthRevisions.generation,
        owner_user_id: sessions.ownerUserId,
        principal: sessions.principal,
        class: sessions.sessionClass,
      })
      .from(sessions)
      .leftJoin(sessionHealthRevisions, eq(sessionHealthRevisions.sessionId, sessions.id))
      .leftJoin(sessionSpawns, eq(sessionSpawns.childId, sessions.id))
      .where(visibleSessionsFilter(authResult.actor))
      .orderBy(desc(sessions.lastMessageAt), desc(sessions.createdAt));

    const visible = new Set(allSessions.map(s => s.id));
    const rows = allSessions.map(({resume_url, ...session}) => ({
      ...session,
      ...(resume_url ? {resume_url} : {}),
      parent_session_id: session.parent_session_id && visible.has(session.parent_session_id) ? session.parent_session_id : null,
    }));
    return NextResponse.json({ sessions: rows }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    logError({
      consequence: 'Unable to list sessions',
      moduleProcess: 'session administration / list all sessions query',
      cause: 'session list query failed',
      error,
    });
    return NextResponse.json(
      { error: 'Unable to list sessions: session administration / list all sessions query - session list query failed', code: 'INTERNAL_ERROR' },
      { status: 500 },
    );
  }
}

/** Create a session, optionally under a topic. Omit topic_id for uncategorized. */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }

    const body = await request.json().catch(() => ({}));
    const validation = createSessionSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        {
          error: 'Unable to create session: session administration / request validation - invalid request body',
          code: 'VALIDATION_ERROR',
          details: validation.error.errors,
        },
        { status: 400 },
      );
    }

    const topicId = validation.data.topic_id ?? null;
    const actor = authResult.actor;
    if (topicId) {
      const denied = await authorizeTopic(actor, topicId, 'Unable to create session');
      if (denied) return NextResponse.json(denied, { status: denied.status });
    }
    const ownerUserId = actor.kind === 'user' ? actor.userId : null;

    if (topicId) {
      const [topic] = await db.select({ id: topics.id, archived: topics.archived }).from(topics).where(eq(topics.id, topicId));
      if (!topic || topic.archived) {
        return NextResponse.json(
          { error: 'Unable to create session: session administration / topic lookup - topic not found or archived', code: 'NOT_FOUND' },
          { status: 404 },
        );
      }
    }

    const sessionId = createId('ses');

    const title = await insertNamedSession({
      id: sessionId,
      topicId,
      title: validation.data.title,
      mode: validation.data.mode ?? 'wild',
      ownerUserId,
      sessionClass: ownerUserId ? 'trusted' : 'unattributed',
      archived: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastMessageAt: null,
    });

    // Invariant: every session has a task. Auto-create one named after it.
    const task = await ensureTaskForSession(sessionId, title, topicId, null, 'human');

    await db.insert(events).values({
      id: createId('evt'),
      sessionId,
      topicId: task.topicId,
      action: 'session.created',
      actor: 'human',
      detailsJson: { title, session_id: sessionId, topic_id: task.topicId },
      createdAt: new Date(),
    });

    return NextResponse.json({
      success: true,
      id: sessionId,
      topic_id: task.topicId,
      title,
      archived: false,
      created_at: new Date().toISOString(),
      last_message_at: null,
    });
  } catch (error) {
    logError({
      consequence: 'Unable to create session',
      moduleProcess: 'session administration / create session transaction',
      cause: 'topic lookup, session insert, or audit event insert failed',
      error,
    });
    return NextResponse.json(
      { error: 'Unable to create session: session administration / create session transaction - topic lookup, session insert, or audit event insert failed', code: 'INTERNAL_ERROR' },
      { status: 500 },
    );
  }
}
