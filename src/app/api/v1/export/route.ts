import { visibleSessionsFilter } from '@/lib/session-access';
import { visibleTopicsFilter } from '@/lib/board-access';
import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { sessions, topics, messages, sessionTokens, events, uiAuth, appInstance } from '@/lib/schema';
import { routeFailure } from '@/lib/route-error';
import { inArray } from 'drizzle-orm';

export const dynamic = 'force-dynamic';




export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const actor = authResult.actor;
    const visible = visibleSessionsFilter(actor);
    const ids = db.select({id:sessions.id}).from(sessions).where(visible);
    const instance = await db.select().from(appInstance);
    const allTopics = await db.select().from(topics).where(visibleTopicsFilter(actor));
    const allSessions = await db.select().from(sessions).where(visible);
    const allMessages = await db.select().from(messages).where(visible && inArray(messages.sessionId,ids));
    const allTokens = await db.select({ 
      id: sessionTokens.id, 
      sessionId: sessionTokens.sessionId, 
      name: sessionTokens.name, 
      canRenameSession: sessionTokens.canRenameSession,
      revoked: sessionTokens.revoked,
      createdAt: sessionTokens.createdAt,
      expiresAt: sessionTokens.expiresAt,
      lastUsedAt: sessionTokens.lastUsedAt
    }).from(sessionTokens).where(visible && inArray(sessionTokens.sessionId,ids));
    const allEvents = await db.select().from(events).where(visible && inArray(events.sessionId,ids));

    return NextResponse.json({
      export_version: '0.1',
      exported_at: new Date().toISOString(),
      app_instance: instance[0],
      topics: allTopics,
      sessions: allSessions,
      messages: allMessages,
      session_tokens: allTokens,
      events: allEvents
    });
  } catch (error) {
    return routeFailure(error, 'Unable to export data', 'data export / full database export query',
      'one or more export table queries failed');
  }
}
