import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { visibleSessionsFilter } from '@/lib/session-access';
import { chatGPTResumeUrl } from '@/lib/chatgpt-session';
import { db } from '@/lib/db';
import { sessions, sessionHealthRevisions, sessionSpawns } from '@/lib/schema';
import { createUiSession } from '@/lib/session-creation';
import { routeFailure } from '@/lib/route-error';
import { desc, eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

/**
 * List sessions visible to the caller: every session for admins (including
 * uncategorized ones), otherwise only owned or principal-linked sessions.
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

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
    return routeFailure(error, 'Unable to list sessions', 'session administration / list all sessions query',
      'session list query failed');
  }
}

/** Create a session, optionally under a topic. Omit topic_id for uncategorized. */
export async function POST(request: NextRequest) {
  return createUiSession(request);
}
