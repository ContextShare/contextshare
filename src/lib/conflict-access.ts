import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from './db';
import { projects, syncConflicts } from './schema';
import { visibleSessionIds } from './session-access';
import type { UiActor, UiAuthError } from './ui-auth';

export function visibleConflictsFilter(actor: UiActor) {
  if (actor.isAdmin) return undefined;
  return or(and(eq(syncConflicts.entityType, 'project'), inArray(syncConflicts.entityId,
    db.select({ id: projects.id }).from(projects).where(eq(projects.ownerUserId, actor.userId)))),
  and(eq(syncConflicts.entityType, 'session'), inArray(syncConflicts.entityId, visibleSessionIds(actor))));
}
export async function authorizeConflict(actor: UiActor, id: string, consequence: string): Promise<UiAuthError | null> {
  if (actor.isAdmin) return null;
  const [row] = await db.select({id: syncConflicts.id}).from(syncConflicts).where(and(eq(syncConflicts.id,id),visibleConflictsFilter(actor))).limit(1);
  return row ? null : { status: 404, code: 'NOT_FOUND', error: `${consequence}: conflict review - conflict not found in your workspace` };
}
