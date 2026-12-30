import { inArray, sql, type SQL } from 'drizzle-orm';
import { db } from './db';
import { messages, sessions } from './schema';

// Escape the escape character before the LIKE wildcards, including when the
// value is a bound column in a batch of autocomplete candidates.
export function literalLike(q: string | SQL) {
  if (typeof q === 'string') return `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  return sql`'%' || replace(replace(replace(${q}, chr(92), chr(92)||chr(92)), '%', chr(92)||'%'), '_', chr(92)||'_') || '%'`;
}

// Manager and channel reads share these fields. Only manager search includes a message ID.
export const messageResultFields = {
  session_id: messages.sessionId,
  ordinal: messages.ordinal,
  role: messages.role,
  content: messages.content,
  created_at: messages.createdAt,
};

/** Callers supply only IDs covered by the current grant or scoped search. */
export async function sessionTitles(sessionIds: string[]) {
  if (!sessionIds.length) return [];
  return db.select({ id: sessions.id, title: sessions.title }).from(sessions)
    .where(inArray(sessions.id, sessionIds));
}
