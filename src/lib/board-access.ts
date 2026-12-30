import { and, eq, inArray, notExists, notInArray, or } from 'drizzle-orm';
import { db } from './db';
import { sessions, tasks, topics } from './schema';
import { visibleSessionIds, visibleSessionsFilter } from './session-access';
import { authorizeProject } from './project-access';
import type { UiActor, UiAuthError } from './ui-auth';

// Imported tasks and categories may predate ownership. A visible session
// grants access to its work item without exposing other sessions on that item.
export function visibleTasksFilter(actor: UiActor) {
  if (actor.isAdmin) return undefined;
  return or(eq(tasks.ownerUserId, actor.userId), inArray(tasks.id,
    db.select({ id: sessions.taskId }).from(sessions).where(visibleSessionsFilter(actor))));
}
export function visibleTopicsFilter(actor: UiActor) {
  if (actor.isAdmin) return undefined;
  return or(eq(topics.ownerUserId, actor.userId), inArray(topics.id,
    db.select({ id: sessions.topicId }).from(sessions).where(visibleSessionsFilter(actor))));
}
function unavailable(consequence: string, kind: string): UiAuthError {
  return { status: 404, code: 'NOT_FOUND', error: `${consequence}: board authorization - ${kind} not found in your workspace` };
}
export async function authorizeTask(actor: UiActor, id: string, consequence: string) {
  if (actor.isAdmin) return null;
  const [row] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id,id),visibleTasksFilter(actor))).limit(1);
  return row ? null : unavailable(consequence, 'task');
}
// Moving a task also files its sessions (database trigger); deleting it unlinks
// them. A member may not make these changes across another user's workspace.
export async function authorizeTaskWrite(actor: UiActor, id: string, consequence: string) {
  const denied = await authorizeTask(actor, id, consequence);
  if (denied || actor.isAdmin) return denied;
  const [other] = await db.select({ id: sessions.id }).from(sessions)
    .where(and(eq(sessions.taskId, id), notInArray(sessions.id, visibleSessionIds(actor)))).limit(1);
  return other ? unavailable(consequence, 'editable task') : null;
}
// Removing a category re-files all its sessions, including through task triggers.
export function editableTopicsFilter(actor: UiActor) {
  if (actor.isAdmin) return undefined;
  return and(eq(topics.ownerUserId, actor.userId), notExists(db.select({ id: sessions.id }).from(sessions)
    .where(and(eq(sessions.topicId, topics.id), notInArray(sessions.id, visibleSessionIds(actor))))));
}
export async function authorizeTopic(actor: UiActor, id: string, consequence: string, ownerOnly = false) {
  if (actor.isAdmin) return null;
  const [row] = await db.select({ id: topics.id }).from(topics).where(and(eq(topics.id,id),
    ownerOnly ? editableTopicsFilter(actor) : visibleTopicsFilter(actor))).limit(1);
  return row ? null : unavailable(consequence, 'category');
}
export async function authorizeTaskReferences(actor: UiActor, body: {parent_id?: string | null; topic_id?: string | null; project_ids?: string[]}, consequence: string) {
  if (actor.isAdmin) return null;
  if (body.parent_id) { const denied = await authorizeTask(actor,body.parent_id,consequence); if (denied) return denied; }
  if (body.topic_id) { const denied = await authorizeTopic(actor,body.topic_id,consequence); if (denied) return denied; }
  for (const id of new Set(body.project_ids)) { const denied = await authorizeProject(actor,id,consequence); if (denied) return denied; }
  return null;
}
