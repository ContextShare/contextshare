import { NextResponse, NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { visibleSessionsFilter } from '@/lib/session-access';
import { db } from '@/lib/db';
import { messages, sessionHealthRevisions, sessions } from '@/lib/schema';
import { sessionRequest } from '@/lib/session-route';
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
  return sessionRequest(request, params.id, {
    consequence: 'Unable to get messages', access: 'Unable to review session',
    moduleProcess: 'session review / message list query',
    cause: 'session lookup or message query failed',
  }, async authResult => {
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
  });
}
