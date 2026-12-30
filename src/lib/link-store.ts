import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import { db } from './db';
import { sessionLinks, sessions } from './schema';
import { createId } from './auth';

const { sessionA, sessionB } = sessionLinks;

/** The path session is authorized by the route. Join only the opposite end
 * and apply the caller's visibility filter before returning its title. */
export function listSessionLinks(id: string, visible: SQL | undefined) {
  return db.select({
    id: sessionLinks.id, other_session_id: sessions.id, other_title: sessions.title,
    label: sessionLinks.label, created_at: sessionLinks.createdAt,
  }).from(sessionLinks).innerJoin(sessions, or(
    and(eq(sessionA, id), eq(sessionB, sessions.id)),
    and(eq(sessionB, id), eq(sessionA, sessions.id)),
  )!).where(visible);
}

/** Normalize the pair once. Concurrent requests in either direction return
 * the original link without changing its label. */
export async function createSessionLink(a: string, b: string, label?: string) {
  const [first, second] = a < b ? [a, b] : [b, a];
  const fields = { id: sessionLinks.id, label: sessionLinks.label, created_at: sessionLinks.createdAt };
  const [created] = await db.insert(sessionLinks).values({
    id: createId('lnk'), sessionA: first, sessionB: second, label: label ?? null,
  }).onConflictDoNothing({ target: [sessionA, sessionB] }).returning(fields);
  if (created) return { ...created, duplicate: false };
  const [existing] = await db.select(fields).from(sessionLinks)
    .where(and(eq(sessionA, first), eq(sessionB, second)));
  if (!existing) throw new Error('Link was removed while resolving a concurrent creation.');
  return { ...existing, duplicate: true };
}

/** Retain idempotent deletes and bind the link to both authorized sessions. */
export async function deleteSessionLink(id: string, linkId: string, visible: SQL | undefined) {
  const allowed = db.select({ id: sessions.id }).from(sessions).where(visible);
  await db.delete(sessionLinks).where(and(
    eq(sessionLinks.id, linkId), or(eq(sessionA, id), eq(sessionB, id)),
    visible && inArray(sessionA, allowed), visible && inArray(sessionB, allowed),
  ));
}
