import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { createHash } from 'node:crypto';
import { authorizeSession, visibleSessionsFilter } from '@/lib/session-access';
import { db } from '@/lib/db';
import { messages, sessionHealthRevisions, sessions } from '@/lib/schema';
import { logError } from '@/lib/logging';
import { and, asc, eq, gt } from 'drizzle-orm';

export const dynamic = 'force-dynamic';
// Appends advance the ordinal. Edits, removals and rebinding advance the
// existing evidence generation. A cursor can only optimize a permitted read.
function cursor(id: string, generation: number | null, ordinal: number) {
  return createHash('sha256').update(JSON.stringify([id, generation ?? 0, ordinal])).digest('hex');
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) {
      return NextResponse.json({ error: authResult.error, code: authResult.code }, { status: authResult.status });
    }
    const denied = await authorizeSession(authResult.actor, params.id, 'Unable to review session');
    if (denied) return authErrorResponse(denied);

    const { id } = params;
    const after = Number(request.nextUrl.searchParams.get('after'));
    const prior = request.nextUrl.searchParams.get('cursor');
    return await db.transaction(async tx => {
      const [session] = await tx.select({ generation: sessionHealthRevisions.generation })
        .from(sessions)
        .leftJoin(sessionHealthRevisions, eq(sessionHealthRevisions.sessionId, sessions.id))
        .where(and(eq(sessions.id, id), visibleSessionsFilter(authResult.actor)));
      if (!session) {
        return NextResponse.json(
          { error: 'Unable to get messages: session review / session lookup - session not found', code: 'NOT_FOUND' },
          { status: 404 }
        );
      }
      const append = Number.isSafeInteger(after) && after > 0 && after <= 2147483647
        && prior === cursor(id, session.generation, after);
      const rows = await tx.select().from(messages)
        .where(and(eq(messages.sessionId, id), append ? gt(messages.ordinal, after) : undefined))
        .orderBy(asc(messages.ordinal));
      const ordinal = rows.at(-1)?.ordinal ?? (append ? after : 0);
      return NextResponse.json({ messages: rows, append, cursor: cursor(id, session.generation, ordinal) },
        { headers: { 'Cache-Control': 'private, no-store' } });
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  } catch (error) {
    logError({
      consequence: 'Unable to get messages',
      moduleProcess: 'session review / message list query',
      cause: 'session lookup or message query failed',
      error,
    });
    return NextResponse.json(
      { error: 'Unable to get messages: session review / message list query - session lookup or message query failed', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
