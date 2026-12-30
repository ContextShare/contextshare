import { NextResponse, NextRequest } from 'next/server';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { managerRequest } from '@/lib/manager-route';
import { db } from '@/lib/db';
import { messages } from '@/lib/schema';
import { literalLike, messageResultFields, sessionTitles } from '@/lib/search-sql';

export const dynamic = 'force-dynamic';

/**
 * Self-hosted retrieval (the "RAG" layer): `POST /api/v1/manager/search` with a
 * scoped token (requires read_all). Returns recent messages whose content
 * matches every query term, scoped to the token's folder/session. Zero external
 * cost — it uses Postgres ILIKE over the local message store.
 */
export async function POST(request: NextRequest) {
  return managerRequest(request, {
    permission: 'read_all', consequence: 'Unable to search',
    operation: 'message retrieval', cause: 'message query failed',
  }, async tok => {
    const body = await request.json().catch(() => ({}));
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const terms = query.split(/\s+/).filter(Boolean).slice(0, 6);
    if (terms.length === 0) {
      return NextResponse.json({ error: 'Unable to search: retrieval / query validation - query is required', code: 'VALIDATION_ERROR' }, { status: 400 });
    }

    const limit = Math.min(50, Math.max(1, Number.isFinite(body.limit) ? Math.floor(body.limit) : 10));
    const sessionId = typeof body.session_id === 'string' && body.session_id ? body.session_id : null;

    const conditions = [];
    if (tok.scope === 'folder' && tok.folderId) conditions.push(eq(messages.topicId, tok.folderId));
    else if (tok.scope === 'session' && tok.sessionId) conditions.push(eq(messages.sessionId, tok.sessionId));
    if (sessionId) conditions.push(eq(messages.sessionId, sessionId));
    for (const term of terms) conditions.push(ilike(messages.content, literalLike(term)));

    const rows = await db
      .select({ id: messages.id, ...messageResultFields })
      .from(messages)
      .where(and(...conditions))
      .orderBy(desc(messages.createdAt))
      .limit(limit);

    const sessionIds = [...new Set(rows.map((r) => r.session_id))];
    const sessionRows = await sessionTitles(sessionIds);
    const titleById = new Map(sessionRows.map((s) => [s.id, s.title]));

    return NextResponse.json({
      results: rows.map(({ id, session_id, role, content, ordinal, created_at }) => ({
        id, session_id, session_title: titleById.get(session_id) ?? null, role, content, ordinal, created_at,
      })),
    });
  });
}
