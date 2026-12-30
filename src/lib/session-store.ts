import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { messages, sessions, sessionTokens, tasks } from './schema';
import { DEFAULT_SESSION_TITLE, generateUniqueTitle } from './naming';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Both task and project detail select from the viewer's visible sessions.
export const sessionMessageCount = sql<number>`(SELECT count(*) FROM ${messages} WHERE ${eq(messages.sessionId, sessions.id)})`.mapWith(Number);

/** An unfiled session returns null. Only a missing session returns undefined. */
export async function sessionTopicId(id: string) {
  const [row] = await db.select({ topicId: sessions.topicId }).from(sessions).where(eq(sessions.id, id));
  return row?.topicId;
}

/** Only after the caller verifies public visibility or a scoped session token.
 * Keep private message metadata out of both transcript responses. */
export function transcriptMessages(sessionId: string) {
  return db.select({
    id: messages.id, ordinal: messages.ordinal, role: messages.role, content: messages.content,
    provider: messages.provider, base_model: messages.BaseModel, observed_at: messages.observedAt,
  }).from(messages).where(eq(messages.sessionId, sessionId)).orderBy(asc(messages.ordinal));
}

// Different native keys (and even different bases, e.g. "Foo" and "Foo 2")
// can compete for the same name. Hold the lock through the actual write.
export async function lockTitleAllocation(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(0, hashtext('pcp.session-task-titles'))`);
}

/** Generated session/task pairs share one name, excluding only their own rows. */
export async function uniqueSessionTitle(
  tx: Tx,
  requested: string | undefined,
  options: { sessionId?: string; pairedTaskId?: string } = {},
): Promise<string> {
  await lockTitleAllocation(tx);
  const rows = await tx.select({ title: sessions.title }).from(sessions)
    .where(options.sessionId ? ne(sessions.id, options.sessionId) : undefined);
  if (options.pairedTaskId) {
    rows.push(...await tx.select({ title: tasks.title }).from(tasks).where(ne(tasks.id, options.pairedTaskId)));
  }
  return generateUniqueTitle(requested, rows.map(row => row.title), DEFAULT_SESSION_TITLE, 200);
}

export async function insertNamedSession(values: Omit<typeof sessions.$inferInsert, 'title'> & { title?: string }) {
  return db.transaction(async tx => {
    const title = await uniqueSessionTitle(tx, values.title);
    await tx.insert(sessions).values({ ...values, title });
    return title;
  });
}

/**
 * Generate a distinct token name within a session, auto-suffixing duplicates so
 * newly created tokens never collide (e.g. "Claude token", "Claude token 2").
 * `excludeTokenId` omits the token being renamed.
 */
export async function uniqueTokenName(
  sessionId: string,
  requested: string | undefined,
  fallback: string,
  excludeTokenId?: string,
): Promise<string> {
  const where = excludeTokenId
    ? and(eq(sessionTokens.sessionId, sessionId), ne(sessionTokens.id, excludeTokenId))
    : eq(sessionTokens.sessionId, sessionId);

  const existing = await db.select({ name: sessionTokens.name }).from(sessionTokens).where(where);
  return generateUniqueTitle(requested, existing.map((row) => row.name), fallback);
}
