import { authorizeTaskWrite, authorizeTopic } from '@/lib/board-access';
import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse, providerSignInRequired } from '@/lib/ui-auth';
import { authorizeSession, isValidPrincipal } from '@/lib/session-access';
import { ownerForPrincipal } from '@/lib/claims';
import { db } from '@/lib/db';
import { events, messages, sessionTokens, compactions, sessions, topics } from '@/lib/schema';
import { logError } from '@/lib/logging';
import { createId } from '@/lib/auth';
import { updateSessionSchema } from '@/lib/validations';
import { uniqueSessionTitle } from '@/lib/session-store';
import { eq, inArray, sql } from 'drizzle-orm';
import { resumePreview } from '@/lib/session-continuation';
import { chatGPTResumeUrl } from '@/lib/chatgpt-session';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }
    const denied = await authorizeSession(authResult.actor, params.id, 'Unable to get session');
    if (denied) return authErrorResponse(denied);

    const withResume = request.nextUrl.searchParams.get('resume') === '1';
    const [session] = await db
      .select({
        id: sessions.id,
        taskId: sessions.taskId,
        agentName: sessions.agentName,
        resumeUrl: withResume ? chatGPTResumeUrl(authResult.actor) : sql<null>`NULL`,
        topicId: sessions.topicId,
        title: sessions.title,
        public: sessions.public,
        mode: sessions.mode,
        archived: sessions.archived,
        createdAt: sessions.createdAt,
        updatedAt: sessions.updatedAt,
        lastMessageAt: sessions.lastMessageAt,
        ownerUserId: sessions.ownerUserId,
        principal: sessions.principal,
        class: sessions.sessionClass,
        topic_title: topics.title
      })
      .from(sessions)
      .leftJoin(topics, eq(sessions.topicId, topics.id))
      .where(eq(sessions.id, params.id));

    if (!session) {
      return NextResponse.json({ error: 'Unable to get session: session review / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    const {taskId,agentName,resumeUrl,...detail}=session;
    if (withResume && agentName==='chatgpt-web') {
      // A missing or stale conversation map must never fall back to the
      // local agent continuation flow.
      return NextResponse.json(resumeUrl ? {...detail,resume:{type:agentName,url:resumeUrl}} : detail,
        {headers:{'Cache-Control':'private, no-store'}});
    }
    if (withResume && authResult.actor.kind==='user' && session.ownerUserId===authResult.userId) {
      const preview=await resumePreview(session.id,authResult.userId,taskId);
      if (preview) {
        const [parent]=await db.execute(sql`SELECT id,title FROM tasks WHERE id=${taskId} AND owner_user_id=${authResult.userId}`);
        const [last]=await db.execute(sql`SELECT c.platform,c.created_at,c.destination_id FROM session_continuations c
          JOIN sessions d ON d.id=c.destination_id WHERE c.source_id=${session.id} AND c.owner_user_id=${authResult.userId}
          AND d.owner_user_id=c.owner_user_id AND d.class<>'group' ORDER BY c.created_at DESC LIMIT 1`);
        return NextResponse.json({...detail,resume:{parent:parent??null,last,revision:preview.revision,state:preview.state}},
          {headers:{'Cache-Control':'private, no-store'}});
      }
    }
    return NextResponse.json(detail);
  } catch (error) {
    logError({ consequence: 'Unable to get session', moduleProcess: 'session review / session detail query', cause: 'session and topic join query failed', error });
    return NextResponse.json({ error: 'Unable to get session: session review / session detail query - session and topic join query failed', code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }
    const denied = await authorizeSession(authResult.actor, params.id, 'Unable to update session');
    if (denied) return authErrorResponse(denied);

    const body = await request.json();
    const validation = updateSessionSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json({ error: 'Unable to update session: session administration / request validation - invalid request body', code: 'VALIDATION_ERROR', details: validation.error.errors }, { status: 400 });
    }

    // A category move can also change which folder-scoped credentials apply.
    if (authResult.method === 'recovery' && Object.keys(validation.data).some(key => key !== 'title')) {
      return authErrorResponse(providerSignInRequired());
    }
    const [existing] = await db.select().from(sessions).where(eq(sessions.id, params.id));
    if (!existing) {
      return NextResponse.json({ error: 'Unable to update session: session administration / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    const { title, topic_id, archived, public: isPublic, mode, principal, class: sessionClass } = validation.data;

    if (topic_id !== undefined && existing.taskId && topic_id !== existing.topicId) {
      const denied = await authorizeTaskWrite(authResult.actor, existing.taskId, 'Unable to move session');
      if (denied) return authErrorResponse(denied);
    }
    if (topic_id) {
      const denied = await authorizeTopic(authResult.actor,topic_id,'Unable to move session');
      if (denied) return authErrorResponse(denied);
    }
    if (!authResult.actor.isAdmin && (principal !== undefined || sessionClass !== undefined)) {
      return NextResponse.json({ error: 'Unable to update session: web UI authorization / admin field check - only admins can change the principal or class', code: 'FORBIDDEN' }, { status: 403 });
    }
    if (principal !== undefined && principal !== null && !isValidPrincipal(principal)) {
      return NextResponse.json({ error: 'Unable to update session: session administration / principal validation - principal must look like platform:id (e.g. telegram:123)', code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    // A newly attached principal that is already linked to a user makes that
    // user the owner (unless the session already has one).
    const autoOwner = principal && !existing.ownerUserId ? await ownerForPrincipal(principal) : null;

    if (topic_id) {
      const [targetTopic] = await db.select().from(topics).where(eq(topics.id, topic_id));
      if (!targetTopic || targetTopic.archived) {
        return NextResponse.json({ error: 'Unable to update session: session administration / target topic lookup - topic not found or archived', code: 'NOT_FOUND' }, { status: 404 });
      }
    }

    const updates = {
      ...(topic_id !== undefined ? { topicId: topic_id } : {}),
      ...(archived !== undefined ? { archived } : {}),
      ...(isPublic !== undefined ? { public: isPublic } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(principal !== undefined ? { principal } : {}),
      ...(sessionClass !== undefined ? { sessionClass } : {}),
      ...(autoOwner ? { ownerUserId: autoOwner } : {}),
      updatedAt: new Date(),
    };

    const finalTitle = await db.transaction(async tx => {
      if (title !== undefined) {
        await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, params.id)).for('update');
        const name = await uniqueSessionTitle(tx, title, { sessionId: params.id });
        await tx.update(sessions).set({ ...updates, title: name }).where(eq(sessions.id, params.id));
        return name;
      }
      await tx.update(sessions).set(updates).where(eq(sessions.id, params.id));
      return existing.title;
    });

    const nextTopicId = topic_id === undefined ? existing.topicId : topic_id;

    await db.insert(events).values({
      id: createId('evt'),
      sessionId: params.id,
      topicId: nextTopicId ?? existing.topicId,
      action: archived === true ? 'session.archived' : archived === false ? 'session.restored'
        : isPublic === true ? 'session.shared' : isPublic === false ? 'session.unshared' : 'session.updated',
      actor: 'human',
      detailsJson: { old_title: existing.title, new_title: finalTitle, old_topic_id: existing.topicId, new_topic_id: nextTopicId, archived: archived ?? existing.archived, public: isPublic ?? existing.public, mode: mode ?? existing.mode, principal: principal === undefined ? existing.principal : principal, class: sessionClass ?? existing.sessionClass },
      createdAt: new Date(),
    });

    return NextResponse.json({
      success: true, id: params.id, title: finalTitle,
      topic_id: nextTopicId, archived: archived ?? existing.archived, public: isPublic ?? existing.public, mode: mode ?? existing.mode,
    });
  } catch (error) {
    logError({ consequence: 'Unable to update session', moduleProcess: 'session administration / update session transaction', cause: 'session lookup, update, or audit event insert failed', error });
    return NextResponse.json({ error: 'Unable to update session: session administration / update session transaction - session lookup, update, or audit event insert failed', code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

/** Permanent delete of a session and all its child data. UI-token only. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }
    const denied = await authorizeSession(authResult.actor, params.id, 'Unable to delete session');
    if (denied) return authErrorResponse(denied);

    const [existing] = await db.select({ id: sessions.id, title: sessions.title }).from(sessions).where(eq(sessions.id, params.id));
    if (!existing) {
      return NextResponse.json({ error: 'Unable to delete session: session administration / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    // Delete child rows first (cascading manually for safety).
    const msgIds = await db.select({ id: messages.id }).from(messages).where(eq(messages.sessionId, params.id));
    if (msgIds.length > 0) {
      await db.delete(messages).where(eq(messages.sessionId, params.id));
    }
    await db.delete(sessionTokens).where(eq(sessionTokens.sessionId, params.id));
    await db.delete(compactions).where(eq(compactions.sessionId, params.id));
    await db.delete(events).where(eq(events.sessionId, params.id));
    await db.delete(sessions).where(eq(sessions.id, params.id));

    // Audit: log to the session's topic (or null) since the session itself is gone.
    await db.insert(events).values({
      id: createId('evt'),
      sessionId: null,
      action: 'session.deleted',
      actor: 'human',
      detailsJson: { session_id: params.id, title: existing.title, message_count: msgIds.length },
      createdAt: new Date(),
    });

    return NextResponse.json({ success: true, id: params.id, deleted: true });
  } catch (error) {
    logError({ consequence: 'Unable to delete session', moduleProcess: 'session administration / permanent delete', cause: 'session or child data deletion failed', error });
    return NextResponse.json({ error: 'Unable to delete session: session administration / permanent delete - session or child data deletion failed', code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}
