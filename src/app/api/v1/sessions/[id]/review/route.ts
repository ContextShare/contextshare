import { privateJson } from '@/lib/private-json';
import { sha256Json } from '@/lib/server-digest';
import { visibleSessionsFilter } from '@/lib/session-access';
import { db } from '@/lib/db';
import { messages, sessionHealthRevisions, sessions } from '@/lib/schema';
import { sessionNotFound, sessionEndpoint } from '@/lib/session-route';
import { and, asc, eq, gt } from 'drizzle-orm';

export const dynamic = 'force-dynamic';
// Appends advance the ordinal. Edits, removals and rebinding advance the
// existing evidence generation. A cursor can only optimize a permitted read.
function cursor(id: string, generation: number | null, ordinal: number) {
  return sha256Json([id, generation ?? 0, ordinal]);
}

export const GET = sessionEndpoint({
  consequence: 'Unable to get messages', access: 'Unable to review session',
  moduleProcess: 'session review / message list query',
  cause: 'session lookup or message query failed',
}, async ({ id }, request, authResult) => {
  const after = Number(request.nextUrl.searchParams.get('after'));
  const prior = request.nextUrl.searchParams.get('cursor');
  return await db.transaction(async tx => {
    const [session] = await tx.select({ generation: sessionHealthRevisions.generation })
      .from(sessions)
      .leftJoin(sessionHealthRevisions, eq(sessionHealthRevisions.sessionId, sessions.id))
      .where(and(eq(sessions.id, id), visibleSessionsFilter(authResult.actor)));
    if (!session) return sessionNotFound('Unable to get messages', 'session review');
    const append = Number.isSafeInteger(after) && after > 0 && after <= 2147483647
      && prior === cursor(id, session.generation, after);
    const rows = await tx.select().from(messages)
      .where(and(eq(messages.sessionId, id), append ? gt(messages.ordinal, after) : undefined))
      .orderBy(asc(messages.ordinal));
    const ordinal = rows.at(-1)?.ordinal ?? (append ? after : 0);
    return privateJson({ messages: rows, append, cursor: cursor(id, session.generation, ordinal) });
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
});
