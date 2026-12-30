import { and, eq, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { events, projects, sessions, taskBoards, taskProjects, taskResources, taskVersions, tasks, topics } from './schema';
import { createId } from './auth';
import { generateUniqueTitle } from './naming';
import { lockTitleAllocation } from './session-store';
import { agentTaskTitle } from './agent-task-title';
import { resolveTaskGroup } from './task-grouping';
import { visibleSessionsFilter } from './session-access';
import { visibleTasksFilter, visibleTopicsFilter } from './board-access';
import { visibleProjectsFilter } from './project-access';
import type { UiActor } from './ui-auth';

/**
 * Sprint-board writes (migration 017). Tasks are units of work inside a
 * category (folder/topic); projects stay pure repo tags linked many-to-many
 * with at most one primary; sessions attach to a single task. All mutations
 * are human-authenticated and audit through the events ledger.
 */

export type TaskRow = typeof tasks.$inferSelect;

/** Client-correctable write error (bad reference, non-empty category, etc.). */
export class TaskError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export class TaskDescriptionConflict extends TaskError {
  constructor(readonly current: string | null) {
    super('task description changed since editing began', 409);
  }
}

export const BOARD_ID = 'board_1';
const DEFAULT_TASK_TITLE = 'New Task';
const DEFAULT_BOARD_NAME = 'Sprint Board';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function audit(tx: Tx, action: string, actor: string, details: Record<string, unknown>, now: Date) {
  await tx.insert(events).values({ id: createId('evt'), action, actor, detailsJson: details, createdAt: now });
}

async function setTaskActor(tx: Tx, actor: string, revertedVersionId?: string) {
  await tx.execute(sql`SELECT set_config('pcp.actor', ${actor}, true)`);
  if (revertedVersionId) await tx.execute(sql`SELECT set_config('pcp.reverted_version_id', ${revertedVersionId}, true)`);
}

/** Keep a member's board name with their workspace. Preserve the original board for administrators. */
export function boardIdFor(actor: import('./ui-auth').UiActor) {
  return actor.isAdmin ? BOARD_ID : `board:${actor.userId}`;
}
export async function ensureBoard(boardId: string, now = new Date()) {
  const [row] = await db.select().from(taskBoards).where(eq(taskBoards.id, boardId)).limit(1);
  if (row) return row;
  const [inserted] = await db
    .insert(taskBoards)
    .values({ id: boardId, name: DEFAULT_BOARD_NAME, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: taskBoards.id })
    .returning();
  if (inserted) return inserted;
  const [again] = await db.select().from(taskBoards).where(eq(taskBoards.id, boardId)).limit(1);
  return again!;
}

export async function setBoardName(boardId: string, name: string, actor: string, now = new Date()) {
  await ensureBoard(boardId, now);
  const [row] = await db
    .update(taskBoards)
    .set({ name, updatedAt: now })
    .where(eq(taskBoards.id, boardId))
    .returning();
  await db.insert(events).values({ id: createId('evt'), action: 'board.renamed', actor, detailsJson: { name }, createdAt: now });
  return row;
}

/** Position just after the last sibling (tasks with the same parent/category). */
export async function nextSiblingPosition(tx: Tx, topicId: string | null, parentId: string | null): Promise<number> {
  const where = parentId
    ? eq(tasks.parentId, parentId)
    : topicId
      ? and(eq(tasks.topicId, topicId), isNull(tasks.parentId))
      : and(isNull(tasks.topicId), isNull(tasks.parentId));
  const [row] = await tx.select({ m: max(tasks.position) }).from(tasks).where(where);
  return Number(row?.m ?? 0) + 1;
}

export interface CreateTaskInput {
  ownerUserId?: string;
  title?: string | null;
  description?: string | null;
  externalKey?: string | null;
  topicId?: string | null;
  parentId?: string | null;
  priority?: number | null;
  expectedTurns?: number | null;
  dueAt?: string | null;
  projectIds?: string[];
  primaryProjectId?: string | null;
}

export async function createTask(input: CreateTaskInput, actor: string, now = new Date()) {
  return createTaskRecord(input, actor, now);
}

async function createTaskRecord(input: CreateTaskInput, actor: string, now: Date, sessionId?: string) {
  if (input.projectIds?.length) await assertProjectIds([...new Set(input.projectIds)]);
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    let topicId = input.topicId ?? null;
    let parentId = input.parentId ?? null;
    if (parentId) {
      const [parent] = await tx.select().from(tasks).where(eq(tasks.id, parentId)).limit(1);
      if (!parent) throw new TaskError('parent task not found');
      topicId = parent.topicId; // a subtask inherits its parent's category
    }
    if (topicId) {
      const [topic] = await tx.select({ id: topics.id }).from(topics).where(eq(topics.id, topicId)).limit(1);
      if (!topic) throw new TaskError('category not found');
    }

    await lockTitleAllocation(tx);
    let ownerUserId = input.ownerUserId;
    let inheritedTopic: string | undefined;
    if (sessionId) {
      // Use the stored session identity. An unowned import must remain unowned.
      const [session] = await tx.select({ owner: sessions.ownerUserId, task: sessions.taskId,
        project: sessions.projectId, topic: sessions.topicId, mode: sessions.mode, public: sessions.public,
        archived: sessions.archived, kind: sessions.sessionClass })
        .from(sessions).where(eq(sessions.id, sessionId)).for('update');
      if (!session) throw new TaskError('session not found', 404);
      if (session.task) throw new TaskError('session already has a task', 409);
      ownerUserId = session.owner ?? undefined;
      // Only auto-paired private web sessions participate. An explicit
      // category wins over a title prefix and the configured default.
      if (actor==='human' && ownerUserId && topicId===session.topic && !parentId && !input.projectIds?.length &&
          !session.project && !session.archived && !session.public && session.mode!=='locked' && session.kind==='trusted') {
        const group = await resolveTaskGroup(tx,ownerUserId,{topicId,title:input.title ?? undefined});
        if (group) {
          parentId=group.id;
          topicId=group.topicId;
          if (topicId && topicId!==session.topic) inheritedTopic=topicId;
        }
      }
    }
    const existing = await tx.select({ title: tasks.title }).from(tasks);
    const title = generateUniqueTitle(input.title, existing.map((t) => t.title), DEFAULT_TASK_TITLE, 200);
    const position = await nextSiblingPosition(tx, topicId, parentId);
    const id = createId('tsk');

    const [row] = await tx
      .insert(tasks)
      .values({
        id,
        parentId,
        ownerUserId,
        topicId,
        title,
        description: input.description || null,
        externalKey: input.externalKey || null,
        priority: clampPriority(input.priority),
        expectedTurns: input.expectedTurns ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        position,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (input.projectIds?.length) {
      await setTaskProjectsInternal(tx, id, input.projectIds, input.primaryProjectId ?? null, now);
    }

    await audit(tx, 'task.created', actor, { task_id: id, title, topic_id: topicId, parent_id: parentId }, now);
    if (sessionId) {
      await tx.update(sessions).set({ taskId: id, topicId: inheritedTopic, updatedAt: now }).where(eq(sessions.id, sessionId));
      await tx.insert(events).values({
        id: createId('evt'), sessionId, action: 'task.session_linked', actor,
        detailsJson: { task_id: id, session_id: sessionId, auto: true }, createdAt: now,
      });
    }
    return row;
  });
}

function clampPriority(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Math.max(0, Math.min(3, Math.trunc(value)));
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  expectedDescription?: string | null;
  topicId?: string | null;
  parentId?: string | null;
  completed?: boolean;
  priority?: number | null;
  expectedTurns?: number | null;
  dueAt?: string | null;
  position?: number;
}

async function assertAcyclic(tx: Tx, id: string, parentId: string) {
  const cycle = await tx.execute(sql`with recursive ancestors(id, parent_id) as (
    select id, parent_id from tasks where id = ${parentId} union
    select t.id, t.parent_id from tasks t join ancestors a on t.id = a.parent_id
  ) select 1 from ancestors where id = ${id} limit 1`);
  if (cycle.length) throw new TaskError('a task cannot be placed inside its own subtree');
}

export async function updateTask(id: string, input: UpdateTaskInput, editor: UiActor, now = new Date()) {
  const { expectedDescription, ...patch } = input;
  const actor = `human:${editor.userId}`;
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    // Recheck visibility on the locked row. A second editor must compare
    // against the first commit before changing any fields or creating history.
    const [current] = await tx.select().from(tasks)
      .where(and(eq(tasks.id, id), visibleTasksFilter(editor))).limit(1).for('update');
    if (!current) return null;
    if (expectedDescription !== undefined && (current.description ?? '') !== (expectedDescription ?? '')) {
      throw new TaskDescriptionConflict(current.description);
    }

    const set: Partial<TaskRow> = { updatedAt: now };
    if (patch.title !== undefined) set.title = patch.title.trim().slice(0, 200) || current.title;
    if (patch.description !== undefined) set.description = patch.description || null;
    if (patch.priority !== undefined) set.priority = clampPriority(patch.priority);
    if (patch.expectedTurns !== undefined) set.expectedTurns = patch.expectedTurns;
    if (patch.dueAt !== undefined) set.dueAt = patch.dueAt ? new Date(patch.dueAt) : null;
    if (patch.position !== undefined) set.position = patch.position;
    if (patch.topicId !== undefined) set.topicId = patch.topicId;
    if (patch.parentId !== undefined) {
      set.parentId = patch.parentId;
      if (patch.parentId) {
        await assertAcyclic(tx, id, patch.parentId);
        const [parent] = await tx.select().from(tasks).where(eq(tasks.id, patch.parentId)).limit(1);
        if (!parent) throw new TaskError('parent task not found');
        set.topicId = parent.topicId;
      }
    }
    if (patch.completed !== undefined) {
      set.completed = patch.completed;
      set.completedAt = patch.completed ? now : null;
    }

    const [row] = await tx.update(tasks).set(set).where(eq(tasks.id, id)).returning();
    const fields = Object.entries(patch).filter(([, value]) => value !== undefined).map(([field]) => field);
    await audit(tx, 'task.updated', actor, { task_id: id, fields }, now);
    return row;
  });
}

/** Delete a task only when it has no subtasks (a completed task may be deleted too). */
export async function deleteTask(id: string, actor: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [children] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.parentId, id)).limit(1);
    if (children) throw new TaskError('task has subtasks; delete them first', 409);
    const [row] = await tx.delete(tasks).where(eq(tasks.id, id)).returning();
    if (row) await audit(tx, 'task.deleted', actor, { task_id: id, title: row.title }, now);
    return row ?? null;
  });
}

/** Shared by task project writes, picker options and inferred links. */
export function maintenanceTaskConflict() {
  return sql<boolean>`(${projects.ownerUserId} IS DISTINCT FROM ${tasks.ownerUserId} OR EXISTS (
    SELECT FROM sessions s WHERE s.task_id=${tasks.id} AND NOT s.archived AND
      (s.owner_user_id IS DISTINCT FROM ${projects.ownerUserId} OR s.device_id IS DISTINCT FROM ${projects.maintenanceDeviceId})
  ))`;
}

async function checkLocalProjects(tx:Tx, taskId:string, ids:string[]) {
  if (!ids.length) return;
  const local = await tx.execute<{incompatible:boolean}>(sql`
    SELECT ${maintenanceTaskConflict()} AS incompatible FROM projects CROSS JOIN tasks WHERE tasks.id=${taskId}
      AND projects.id IN ${ids} AND projects.maintenance_device_id IS NOT NULL`);
  if (local.length>1 || local[0]?.incompatible)
    throw new TaskError('a local maintenance project can only be linked to work on its own device',409);
}

async function setTaskProjectsInternal(tx: Tx, taskId: string, projectIds: string[], primaryProjectId: string | null, now: Date) {
  const unique = [...new Set(projectIds)];
  await checkLocalProjects(tx, taskId, unique);
  await tx.delete(taskProjects).where(eq(taskProjects.taskId, taskId));
  for (const projectId of unique) {
    await tx
      .insert(taskProjects)
      .values({ taskId, projectId, isPrimary: projectId === primaryProjectId, createdAt: now })
      .onConflictDoNothing({ target: [taskProjects.taskId, taskProjects.projectId] });
  }
}

/** Shared by the visible board and the unassigned review's stale-write check. */
export function inferredProjectSource() {
  return and(eq(sessions.archived, false), ne(sessions.sessionClass, 'group'),
    isNotNull(sessions.taskId), isNotNull(sessions.projectId),
    sql`NOT EXISTS(SELECT FROM projects JOIN tasks ON tasks.id=${sessions.taskId}
      WHERE projects.id=${sessions.projectId} AND projects.maintenance_device_id IS NOT NULL
        AND ${maintenanceTaskConflict()})`,
    sql`NOT EXISTS(SELECT FROM task_versions v WHERE v.task_id=${sessions.taskId}
      AND v.action IN ('task.project_linked','task.project_unlinked','task.project_updated'))`);
}

export async function setTaskProjects(taskId: string, projectIds: string[], primaryProjectId: string | null, actor: string,
  now = new Date(), onlyIfUnassigned = false) {
  const ids = [...new Set(projectIds)];
  if (primaryProjectId && !ids.includes(primaryProjectId)) throw new TaskError('primary project must be one of the linked projects');
  await assertProjectIds(ids);
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [task] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).for('update');
    if (!task) throw new TaskError('task not found', 404);
    const previous = await tx.select().from(taskProjects).where(eq(taskProjects.taskId, taskId));
    if (onlyIfUnassigned) {
      const [inferred] = await tx.select({ id: sessions.id }).from(sessions)
        .where(and(eq(sessions.taskId, taskId), inferredProjectSource())).limit(1);
      if (previous.length || inferred) throw new TaskError('project assignment changed since review. Refresh the task list.', 409);
      const current = await tx.select({ id: projects.id }).from(projects)
        .where(and(inArray(projects.id, ids), eq(projects.archived,false))).for('share');
      if (current.length !== ids.length) throw new TaskError('project unavailable. Refresh the task list.', 409);
    }
    const changes = previous.length !== ids.length || previous.some(row =>
      !ids.includes(row.projectId) || row.isPrimary !== (row.projectId === primaryProjectId),
    );
    await setTaskProjectsInternal(tx, taskId, ids, primaryProjectId, now);
    if (changes) await tx.execute(sql`SELECT pcp_queue_notification('task.updated', ${taskId}, ARRAY['projects'])`);
    await audit(tx, 'task.projects_set', actor, { task_id: taskId, project_ids: ids, primary_project_id: primaryProjectId }, now);
    return ids;
  });
}

async function assertProjectIds(ids: string[]) {
  if (!ids.length) return;
  const rows = await db.select({ id: projects.id }).from(projects).where(inArray(projects.id, ids));
  if (rows.length !== ids.length) throw new TaskError('one or more projects not found');
}

export async function addTaskResource(taskId: string, input: { title: string; url: string; kind?: 'doc' | 'remote' | 'local'; source?: 'agent' | 'human' }, actor: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [row] = await tx.insert(taskResources)
      .values({ id: createId('res'), taskId, title: input.title.trim(), url: input.url.trim(), kind: input.kind ?? 'doc', source: input.source ?? 'human', createdAt: now })
      .returning();
    await audit(tx, 'task.resource_added', actor, { task_id: taskId, resource_id: row.id, kind: row.kind, source: row.source }, now);
    return row;
  });
}

export async function removeTaskResource(taskId: string, resourceId: string, actor: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [row] = await tx.delete(taskResources)
      .where(and(eq(taskResources.id, resourceId), eq(taskResources.taskId, taskId)))
      .returning();
    if (row) await audit(tx, 'task.resource_removed', actor, { task_id: taskId, resource_id: resourceId }, now);
    return row ?? null;
  });
}

async function checkSessionDevice(tx: Tx, taskId: string, sessionId: string) {
  const [wrongDevice] = await tx.execute(sql`
    SELECT FROM task_projects t JOIN projects p ON p.id=t.project_id
      JOIN sessions s ON s.id=${sessionId}
    WHERE t.task_id=${taskId} AND p.maintenance_device_id IS NOT NULL AND NOT s.archived
      AND (s.device_id IS DISTINCT FROM p.maintenance_device_id OR
        p.owner_user_id IS NULL OR s.owner_user_id IS DISTINCT FROM p.owner_user_id)`);
  if (wrongDevice) throw new TaskError('a local maintenance task only accepts sessions from its own device', 409);
}

export async function linkTaskSession(taskId: string, sessionId: string, actor: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [task] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
    if (!task) throw new TaskError('task not found');
    await checkSessionDevice(tx,taskId,sessionId);
    const [row] = await tx.update(sessions).set({ taskId, updatedAt: now }).where(eq(sessions.id, sessionId)).returning();
    if (row) await audit(tx, 'task.session_linked', actor, { task_id: taskId, session_id: sessionId }, now);
    return row ?? null;
  });
}

export async function unlinkTaskSession(taskId: string, sessionId: string, actor: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const [row] = await tx.update(sessions).set({ taskId: null, updatedAt: now }).where(and(eq(sessions.id, sessionId), eq(sessions.taskId, taskId))).returning();
    if (row) await audit(tx, 'task.session_unlinked', actor, { task_id: taskId, session_id: sessionId }, now);
    return row ?? null;
  });
}

// Create and link a task for a newly inserted session in a single transaction.
export async function ensureTaskForSession(sessionId: string, title: string, topicId: string | null, externalKey: string | null, actor: string, now = new Date()) {
  return createTaskRecord({ title, topicId, externalKey }, actor, now, sessionId);
}

/**
 * Move a session to another category and keep its task consistent: the task's
 * own category follows, and every session bound to that task moves with it.
 * Returns the affected session ids and task id (or null when there is no task).
 */
export async function moveSessionWithTask(sessionId: string, topicId: string | null, actor: string, now = new Date()) {
  const [session] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!session) return null;

  return db.transaction(async (tx) => {
    await setTaskActor(tx, actor);
    const taskId = session.taskId;
    if (!taskId) {
      await tx.update(sessions).set({ topicId, updatedAt: now }).where(eq(sessions.id, sessionId));
      await tx.insert(events).values({ id: createId('evt'), sessionId, action: 'session.moved_topic', actor, detailsJson: { topic_id: topicId }, createdAt: now });
      return { movedSessionIds: [session.id], movedTaskId: null };
    }
    const siblings = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.taskId, taskId));
    const movedSessionIds = siblings.map((s) => s.id);
    await tx.update(sessions).set({ topicId, updatedAt: now }).where(eq(sessions.taskId, taskId));
    await tx.update(tasks).set({ topicId, updatedAt: now }).where(eq(tasks.id, taskId));
    await tx.insert(events).values({ id: createId('evt'), sessionId, action: 'task.moved_with_sessions', actor, detailsJson: { task_id: taskId, topic_id: topicId, session_ids: movedSessionIds }, createdAt: now });
    return { movedSessionIds, movedTaskId: taskId };
  });
}

export async function revertTaskVersion(taskId: string, versionId: string, user: UiActor, now = new Date()) {
  const actor = `human:${user.userId}`;
  return db.transaction(async (tx) => {
    const [version] = await tx.select().from(taskVersions)
      .where(and(eq(taskVersions.id, versionId), eq(taskVersions.taskId, taskId)))
      .limit(1);
    if (!version) throw new TaskError('version not found', 404);
    const snapshot = version.beforeSnapshotJson as Record<string, unknown> | null;
    if (!snapshot) throw new TaskError('the selected version has no prior task state', 409);

    await setTaskActor(tx, actor, versionId);
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for('update');
    if (!current || (!user.isAdmin && current.ownerUserId !== user.userId)) throw new TaskError('task not found', 404);

    const changes = (version.changedFieldsJson ?? {}) as Record<string, { before?: unknown; after?: unknown }>;
    if (version.action === 'task.project_linked' || version.action === 'task.project_unlinked' || version.action === 'task.project_updated') {
      const relation = changes.project;
      const target = relation?.before as Record<string, unknown> | null | undefined;
      const currentRelation = relation?.after as Record<string, unknown> | null | undefined;
      const projectId = String(target?.project_id ?? currentRelation?.project_id ?? '');
      if (!projectId) throw new TaskError('the selected version has no project identity to revert', 409);
      const [project] = await tx.select({id: projects.id}).from(projects).where(and(eq(projects.id,projectId),visibleProjectsFilter(user)));
      if (target) await checkLocalProjects(tx,taskId,[projectId]);
      if (!project) throw new TaskError('the selected project is no longer available', 409);
      if (target) {
        const isPrimary = target.is_primary === true;
        if (isPrimary) await tx.update(taskProjects).set({isPrimary:false}).where(and(eq(taskProjects.taskId,taskId),eq(taskProjects.isPrimary,true)));
        await tx.insert(taskProjects).values({ taskId, projectId, isPrimary, createdAt: now })
          .onConflictDoUpdate({target:[taskProjects.taskId,taskProjects.projectId],set:{isPrimary}});
      } else {
        await tx.delete(taskProjects).where(and(eq(taskProjects.taskId, taskId), eq(taskProjects.projectId, projectId)));
      }
    } else if (version.action === 'task.resource_added' || version.action === 'task.resource_removed' || version.action === 'task.resource_updated') {
      const relation = changes.resource;
      const target = relation?.before as Record<string, unknown> | null | undefined;
      const currentRelation = relation?.after as Record<string, unknown> | null | undefined;
      const resourceId = String(target?.resource_id ?? currentRelation?.resource_id ?? '');
      if (!resourceId) throw new TaskError('the selected version has no resource identity to revert', 409);
      if (target) {
        const restored = await tx.execute(sql`INSERT INTO task_resources (id, task_id, title, url, kind, source, created_at)
          VALUES (${resourceId}, ${taskId}, ${String(target.title ?? '')}, ${String(target.url ?? '')}, ${String(target.kind ?? 'doc')}, ${String(target.source ?? 'human')}, ${String(target.created_at ?? now.toISOString())}::timestamptz)
          ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, url = EXCLUDED.url, kind = EXCLUDED.kind, source = EXCLUDED.source
          WHERE task_resources.task_id = EXCLUDED.task_id RETURNING id`);
        if (!restored.length) throw new TaskError('the resource now belongs to another task', 409);
      } else {
        await tx.delete(taskResources).where(and(eq(taskResources.id, resourceId), eq(taskResources.taskId, taskId)));
      }
    } else if (version.action === 'task.session_linked' || version.action === 'task.session_unlinked') {
      const sessionChange = changes.session_id;
      const taskChange = changes.session_task_id;
      const sessionId = String(sessionChange?.after ?? sessionChange?.before ?? '');
      if (!sessionId) throw new TaskError('the selected version has no session identity to revert', 409);
      const targetTaskId = typeof taskChange?.before === 'string' ? taskChange.before : null;
      const expected = typeof taskChange?.after === 'string' ? taskChange.after : null;
      for (const ref of new Set([expected, targetTaskId])) {
        if (!ref || ref === taskId) continue;
        const [other] = await tx.select({id: tasks.id}).from(tasks).where(and(eq(tasks.id,ref),visibleTasksFilter(user)));
        if (!other) throw new TaskError('the related task is no longer available', 409);
      }
      if (targetTaskId) await checkSessionDevice(tx,targetTaskId,sessionId);
      const moved = await tx.update(sessions).set({ taskId: targetTaskId, updatedAt: now }).where(and(
        eq(sessions.id, sessionId), visibleSessionsFilter(user), expected ? eq(sessions.taskId, expected) : isNull(sessions.taskId),
      )).returning({id:sessions.id});
      if (!moved.length) throw new TaskError('the session has moved or is no longer available', 409);
    } else if (version.action === 'task.created') {
      throw new TaskError('the task creation entry has no prior task state', 409);
    } else {
      const parentId = typeof snapshot.parent_id === 'string' ? snapshot.parent_id : null;
      const topicId = typeof snapshot.topic_id === 'string' ? snapshot.topic_id : null;
      if (parentId) {
        const [parent] = await tx.select({ id: tasks.id, topicId: tasks.topicId }).from(tasks).where(and(eq(tasks.id, parentId), visibleTasksFilter(user))).limit(1);
        if (!parent) throw new TaskError('the selected version refers to a parent task that no longer exists', 409);
        await assertAcyclic(tx, taskId, parentId);
        if (parent.topicId !== topicId) throw new TaskError('the selected version has an invalid category for its parent task', 409);
      }
      if (topicId) {
        const [topic] = await tx.select({ id: topics.id }).from(topics).where(and(eq(topics.id, topicId),visibleTopicsFilter(user))).limit(1);
        if (!topic) throw new TaskError('the selected version refers to a category that no longer exists', 409);
      }

      await tx.update(tasks).set({
        parentId,
        topicId,
        title: typeof snapshot.title === 'string' ? snapshot.title : current.title,
        description: typeof snapshot.description === 'string' ? snapshot.description : null,
        completed: snapshot.completed === true,
        completedAt: typeof snapshot.completed_at === 'string' ? new Date(snapshot.completed_at) : null,
        priority: typeof snapshot.priority === 'number' ? snapshot.priority : null,
        expectedTurns: typeof snapshot.expected_turns === 'number' ? snapshot.expected_turns : null,
        dueAt: typeof snapshot.due_at === 'string' ? new Date(snapshot.due_at) : null,
        position: typeof snapshot.position === 'number' ? snapshot.position : current.position,
        updatedAt: now,
      }).where(eq(tasks.id, taskId));
    }

    const [recorded] = await tx.select({id:taskVersions.id}).from(taskVersions).where(and(
      eq(taskVersions.taskId, taskId), eq(taskVersions.revertedVersionId, versionId), sql`task_versions.xmin = pg_current_xact_id()::xid`,
    )).limit(1);
    if (!recorded) throw new TaskError('this revert would make no change', 409);
    await audit(tx, 'task.reverted', actor, { task_id: taskId, version_id: versionId }, now);
    const [row] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
    return row!;
  });
}

export interface EnsureTaskByKeyInput {
  externalKey?: string | null;
  title?: string | null;
  topicId?: string | null;
  projectId?: string | null;
  priority?: number | null;
  expectedTurns?: number | null;
  dueAt?: string | null;
}

/**
 * Find a task by its stable external key, or create one, and apply any
 * provided attributes. Used by the sync plugins so a re-upload of the same
 * session updates its task instead of forking a new one.
 */
export async function ensureTaskByExternalKey(input: EnsureTaskByKeyInput, actor: string, now = new Date()): Promise<{ task: TaskRow; created: boolean }> {
  const codex = input.externalKey?.includes(':codex:');
  if (codex && input.title != null && !agentTaskTitle(input.title)) throw new TaskError('Codex task sync requires a descriptive title', 422);
  if (input.externalKey) {
    const [existing] = await db.select().from(tasks).where(eq(tasks.externalKey, input.externalKey)).limit(1);
    if (existing) {
      const set: Partial<TaskRow> = {};
      if (input.title) set.title = input.title.trim().slice(0, 200);
      if (input.topicId !== undefined) set.topicId = input.topicId;
      if (input.priority !== undefined) set.priority = clampPriority(input.priority);
      if (input.expectedTurns !== undefined) set.expectedTurns = input.expectedTurns;
      if (input.dueAt !== undefined) set.dueAt = input.dueAt ? new Date(input.dueAt) : null;
      if (Object.keys(set).length) {
        set.updatedAt = now;
        const [updated] = await db.update(tasks).set(set).where(eq(tasks.id, existing.id)).returning();
        existing.title = updated.title;
      }
      if (input.projectId) await setTaskProjects(existing.id, [input.projectId], input.projectId, actor, now);
      return { task: existing, created: false };
    }
    // An imported session can be consolidated under another task. Its stable
    // session key remains an alias, not permission to recreate or rename a task.
    const [bound] = await db.select({ task: tasks }).from(sessions)
      .innerJoin(tasks, eq(tasks.id, sessions.taskId)).where(eq(sessions.externalKey, input.externalKey)).limit(1);
    if (bound) return { task: bound.task, created: false };
  }
  if (codex && !input.title) throw new TaskError('Codex task creation requires a descriptive title', 422);
  const created = await createTask({
    title: input.title,
    externalKey: input.externalKey,
    topicId: input.topicId,
    priority: input.priority,
    expectedTurns: input.expectedTurns,
    dueAt: input.dueAt,
    projectIds: input.projectId ? [input.projectId] : undefined,
    primaryProjectId: input.projectId ?? undefined,
  }, actor, now);
  return { task: created, created: true };
}
