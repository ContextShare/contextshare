import { NextResponse, NextRequest } from 'next/server';
import { managerRequest } from '@/lib/manager-route';
import { coversSession } from '@/lib/scoped-token';
import { db } from '@/lib/db';
import { topics, sessions } from '@/lib/schema';

export const dynamic = 'force-dynamic';

/**
 * Scoped folder/session tree: `GET /api/v1/manager/tree` with a scoped token.
 * Requires `read_all`. A global token sees every folder and session; a folder
 * token sees only its own folder; a session token sees only its own session.
 * Used by the global token manager UI (file-tree scope selector) and by the DSH
 * worker to route recording to a session.
 */
export async function GET(request: NextRequest) {
  return managerRequest(request, {
    permission: 'read_all', consequence: 'Unable to read tree',
    operation: 'tree query', cause: 'folder or session query failed',
  }, async tok => {
    const folderRows = await db
      .select({ id: topics.id, title: topics.title, archived: topics.archived })
      .from(topics)
      .orderBy(topics.createdAt);

    const sessionRows = await db
      .select({
        id: sessions.id,
        topic_id: sessions.topicId,
        title: sessions.title,
        archived: sessions.archived,
        last_message_at: sessions.lastMessageAt,
      })
      .from(sessions)
      .orderBy(sessions.lastMessageAt);

    const visibleFolders = tok.scope === 'folder' && tok.folderId
      ? folderRows.filter((f) => f.id === tok.folderId)
      : tok.scope === 'session'
        ? []
        : folderRows;

    const visibleSessions = sessionRows.filter(s => coversSession(tok, s.id, s.topic_id));

    const folders = visibleFolders
      .filter((f) => !f.archived)
      .map((f) => ({
        id: f.id,
        title: f.title,
        sessions: visibleSessions
          .filter((s) => s.topic_id === f.id && !s.archived)
          .map((s) => ({ id: s.id, title: s.title, last_message_at: s.last_message_at })),
      }));

    const uncategorized = visibleSessions
      .filter((s) => s.topic_id == null && !s.archived)
      .map((s) => ({ id: s.id, title: s.title, last_message_at: s.last_message_at }));

    return NextResponse.json({ folders, uncategorized });
  });
}
