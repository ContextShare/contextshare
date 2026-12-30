import { visibleTasksFilter, visibleTopicsFilter } from '@/lib/board-access';
import { visibleSessionsFilter } from '@/lib/session-access';
import { sessionMessageCount } from './session-store';
import { chatGPTResumeUrl } from './chatgpt-session';
import { visibleProjectsFilter } from '@/lib/project-access';
import type { UiActor } from './ui-auth';
import { and, asc, count, desc, eq, isNotNull, max, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { messages, projects, sessions, sessionPresence, syncReceipts, taskProjects, taskResources, taskVersions, tasks, topics } from './schema';
import { boardIdFor, ensureBoard, inferredProjectSource, maintenanceTaskConflict, type TaskRow } from './task-store';
import { sortTasks, TASK_SESSION_PAGE_SIZE, taskSessionPage, type BoardView, type TaskDetail, type TaskItem, type TaskSession, type TaskSortKey, type SortDir, type TaskVersion } from './task-types';

/** Board reads use the same workspace scope as task search and direct links. */

interface TaskMeta {
  tree: ReturnType<typeof visibleTaskTree>;
  topics: Map<string, string>;
  projects: Map<string, { id: string; display_name: string }>;
  projectIds: Map<string, string[]>;
  primaryProject: Map<string, string>;
  sessionCount: Map<string, number>;
  maintenanceDevice: Map<string, string | null>;
  maintenanceProjects: Map<string, string[]>;
}

async function projectMeta(actor: UiActor) {
  const rows = await db.select({ id: projects.id, display_name: projects.displayName, canonical_key: projects.canonicalKey,
    maintenance_device_id: projects.maintenanceDeviceId, archived: projects.archived })
    .from(projects).where(visibleProjectsFilter(actor)).orderBy(asc(projects.displayName));
  const refs = new Map(rows.map((r) => [r.id, { id: r.id, display_name: r.display_name }]));
  return { refs, list: rows };
}

async function eligibleMaintenanceProjects(actor: UiActor, taskId?: string) {
  // Return only compatible project IDs. Device names can be reused by distinct owners.
  const rows = await db.select({ task:tasks.id, project:projects.id }).from(tasks)
    .innerJoin(projects,eq(projects.ownerUserId,tasks.ownerUserId))
    .where(and(taskId ? eq(tasks.id,taskId) : undefined, visibleTasksFilter(actor), visibleProjectsFilter(actor),
      isNotNull(projects.maintenanceDeviceId), eq(projects.archived,false), sql`NOT ${maintenanceTaskConflict()}`));
  const allowed = new Map<string,string[]>();
  for (const {task,project} of rows) {
    const ids = allowed.get(task) ?? [];
    ids.push(project);
    allowed.set(task,ids);
  }
  return allowed;
}

async function taskProjectLinks(actor:UiActor): Promise<{ projectIds: Map<string, string[]>; primaryProject: Map<string, string> }> {
  const rows = await db.select().from(taskProjects);
  const projectIds = new Map<string, string[]>();
  const primaryProject = new Map<string, string>();
  for (const row of rows) {
    const list = projectIds.get(row.taskId) ?? [];
    list.push(row.projectId);
    projectIds.set(row.taskId, list);
    if (row.isPrimary) primaryProject.set(row.taskId, row.projectId);
  }
  // A unique session project supplies a display default only. Keep explicit
  // multi-project tags, intentional removal and the shared task record intact.
  const inferred=await db.select({task:sessions.taskId,project:sessions.projectId}).from(sessions)
    .where(and(visibleSessionsFilter(actor),inferredProjectSource()))
    .groupBy(sessions.taskId,sessions.projectId);
  const explicit=new Set(projectIds.keys());
  for (const {task,project} of inferred) {
    if (!task || !project || explicit.has(task)) continue;
    const ids=projectIds.get(task) ?? [];
    ids.push(project);
    projectIds.set(task,ids);
    if (ids.length===1) primaryProject.set(task,project);
    else primaryProject.delete(task);
  }
  return { projectIds, primaryProject };
}

async function sessionCounts(actor: UiActor, chronological = false) {
  const firstActivity = new Map<string, Date>();
  const sessionCount = new Map<string, number>();
  const maintenanceDevice = new Map<string, string | null>();
  const turns = new Map<string, number>();
  const lastActivity = new Map<string, Date | null>();
  // One session can have multiple reporters. Count it once and keep its latest
  // open heartbeat. Count messages separately to avoid duplicating turns.
  const rows = await db
    .select({ taskId: sessions.taskId, n: sql<number>`count(DISTINCT ${sessions.id})`,
      last: max(sql<string>`GREATEST(COALESCE(${sessions.lastMessageAt}, ${sessions.updatedAt}), ${sessionPresence.seenAt})`),
      device: sql<string | null>`CASE WHEN COUNT(DISTINCT ${sessions.deviceId}) FILTER (WHERE NOT ${sessions.archived}) = 1
        AND BOOL_AND(${sessions.deviceId} IS NOT NULL) FILTER (WHERE NOT ${sessions.archived})
        THEN MIN(${sessions.deviceId}) FILTER (WHERE NOT ${sessions.archived}) END` })
    .from(sessions)
    .leftJoin(sessionPresence, and(eq(sessionPresence.sessionId, sessions.id), ne(sessionPresence.state, 'closed')))
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of rows) {
    sessionCount.set(row.taskId!, Number(row.n));
    maintenanceDevice.set(row.taskId!, row.device);
    lastActivity.set(row.taskId!, row.last ? new Date(row.last) : null);
  }

  const turnRows = await db
    .select({
      taskId: sessions.taskId,
      n: count(messages.id),
      first: chronological
        ? sql<string>`min(least(${sessions.createdAt}, coalesce(${messages.providerTimestamp}, ${messages.observedAt})))`
        : sql<null>`null`,
    })
    .from(sessions)
    .leftJoin(messages, eq(messages.sessionId, sessions.id))
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of turnRows) {
    turns.set(row.taskId!, Number(row.n));
    if (row.first) firstActivity.set(row.taskId!, new Date(row.first));
  }

  return { sessionCount, maintenanceDevice, turns, lastActivity, firstActivity };
}

/** Fold each visible branch into its parent once, starting at the leaves. */
function visibleTaskTree(rows: TaskRow[], counts: Awaited<ReturnType<typeof sessionCounts>>, chronological: boolean) {
  const tree = new Map(rows.map(({ id, parentId, createdAt }) => {
    // Imported messages may predate the task record.
    const first = chronological ? counts.firstActivity.get(id) ?? createdAt : undefined;
    return [id, {
      parentId, pending: 0, subtaskCount: 0,
      turns: counts.turns.get(id) ?? 0,
      lastActivity: counts.lastActivity.get(id) ?? null,
      firstActivity: first && createdAt < first ? createdAt : first,
    }];
  }));
  for (const node of tree.values()) {
    const parent = node.parentId && tree.get(node.parentId);
    if (parent) parent.pending++;
    else node.parentId = null;
  }

  const ready = [...tree.values()].filter(node => !node.pending);
  for (const node of ready) {
    if (!node.parentId) continue;
    const parent = tree.get(node.parentId)!;
    parent.subtaskCount++;
    parent.turns += node.turns;
    if (node.lastActivity && (!parent.lastActivity || node.lastActivity > parent.lastActivity)) {
      parent.lastActivity = node.lastActivity;
    }
    if (node.firstActivity && parent.firstActivity && node.firstActivity < parent.firstActivity) {
      parent.firstActivity = node.firstActivity;
    }
    if (--parent.pending === 0) ready.push(parent);
  }
  // Only cycle members can still be pending. Ignore those edges in this
  // view while keeping each member's ordinary children and their totals.
  for (const node of tree.values()) if (node.pending) node.parentId = null;
  return tree;
}

function buildTaskItem(row: TaskRow, meta: TaskMeta): TaskItem {
  const projectIds = (meta.projectIds.get(row.id) ?? []).filter(id => meta.projects.has(id));
  const primaryId = meta.primaryProject.get(row.id);
  const project = primaryId ? (meta.projects.get(primaryId) ?? null) : null;
  const branch = meta.tree.get(row.id);
  const currentTurns = branch?.turns ?? 0;
  const expected = row.expectedTurns;
  return {
    id: row.id,
    parent_id: branch?.parentId ?? null,
    topic_id: row.topicId && meta.topics.has(row.topicId) ? row.topicId : null,
    topic_title: row.topicId ? (meta.topics.get(row.topicId) ?? null) : null,
    title: row.title,
    description: row.description,
    completed: row.completed,
    completed_at: row.completedAt ? row.completedAt.toISOString() : null,
    priority: row.priority,
    expected_turns: expected,
    due_at: row.dueAt ? row.dueAt.toISOString() : null,
    position: row.position,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    last_activity_at: branch?.lastActivity?.toISOString() ?? null,
    ...(branch?.firstActivity && { first_activity_at: branch.firstActivity.toISOString() }),
    project,
    project_ids: projectIds,
    subtask_count: branch?.subtaskCount ?? 0,
    session_count: meta.sessionCount.get(row.id) ?? 0,
    maintenance_device_id: meta.maintenanceDevice.get(row.id) ?? null,
    maintenance_project_ids: meta.maintenanceProjects.get(row.id) ?? [],
    current_turns: currentTurns,
    progress: expected ? currentTurns / expected : null,
  };
}

/** The board and detail use the same visible task tree. Even a single
 * task rolls up turns and activity from all its visible descendants. */
async function loadTaskTree(actor: UiActor, { taskId, chronological = false }: {
  taskId?: string; chronological?: boolean;
}) {
  const [topicRows, projectResult, links, counts, taskRows, maintenanceProjects] = await Promise.all([
    db.select({ id: topics.id, title: topics.title, archived: topics.archived }).from(topics)
      .where(visibleTopicsFilter(actor)).orderBy(asc(topics.title)),
    projectMeta(actor),
    taskProjectLinks(actor),
    sessionCounts(actor, chronological),
    db.select().from(tasks).where(visibleTasksFilter(actor)),
    eligibleMaintenanceProjects(actor, taskId),
  ]);

  const meta: TaskMeta = {
    tree: visibleTaskTree(taskRows, counts, chronological),
    topics: new Map(topicRows.map(t => [t.id, t.title])),
    projects: projectResult.refs,
    projectIds: links.projectIds,
    primaryProject: links.primaryProject,
    sessionCount: counts.sessionCount,
    maintenanceDevice: counts.maintenanceDevice,
    maintenanceProjects,
  };
  // Archived categories still label existing tasks but are absent from the picker.
  const categories = topicRows.filter(t => !t.archived).map(t => ({
    id: t.id, title: t.title, open_count: 0, completed_count: 0,
  }));
  return { taskRows, categories, projectResult, meta };
}

export async function listBoard(actor: UiActor, sort: TaskSortKey = 'updated', dir?: SortDir): Promise<BoardView> {
  const board = await ensureBoard(boardIdFor(actor));
  const { taskRows, categories, projectResult, meta } =
    await loadTaskTree(actor, { chronological: sort === 'started' });

  const items = taskRows.map(row => buildTaskItem(row, meta));
  const byCategory = new Map(categories.map(c => [c.id, c]));
  for (const task of items) {
    if (task.topic_id === null || task.parent_id) continue;
    const category = byCategory.get(task.topic_id);
    if (category) category[task.completed ? 'completed_count' : 'open_count']++;
  }

  return {
    board: { id: board.id, name: board.name },
    categories,
    projects: projectResult.list,
    tasks: sortTasks(items, sort, dir),
  };
}

function healthFor(session: { projectId: string | null; lastMessageAt: Date | null }, taskProjectIds: ReadonlySet<string>): TaskSession['health'] {
  const staleMs = 30 * 24 * 60 * 60 * 1000;
  if (!session.lastMessageAt || Date.now() - session.lastMessageAt.getTime() > staleMs) return 'stale';
  if (taskProjectIds.size && session.projectId && !taskProjectIds.has(session.projectId)) return 'drift';
  return 'healthy';
}

/** Best-effort device/agent from a message's metadata/source blobs. */
function readJson(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function taskDetail(actor: UiActor, id: string, sessionPage?: number): Promise<TaskDetail | null> {
  const [row] = await db.select().from(tasks).where(and(eq(tasks.id, id),visibleTasksFilter(actor))).limit(1);
  if (!row) return null;

  const { categories, projectResult, meta } = await loadTaskTree(actor, { taskId: id });
  const task = buildTaskItem(row, meta);
  // Existing callers omit session_page and receive up to 500 rows as before.
  const limit = sessionPage === undefined ? 500 : TASK_SESSION_PAGE_SIZE;
  const page = taskSessionPage(sessionPage ?? 1, task.session_count);

  // The unique (session_id, ordinal) index supplies one latest row. Left joins
  // retain sessions without messages, a project or a sync receipt.
  const latestMessage = db.select({ id: messages.id }).from(messages)
    .where(eq(messages.sessionId, sessions.id)).orderBy(desc(messages.ordinal)).limit(1);
  const sessionRows = await db
    .select({
      id: sessions.id,
      title: sessions.title,
      context_title: sessions.contextTitle,
      last_message_at: sessions.lastMessageAt,
      project_id: sessions.projectId,
      project_name: projects.displayName,
      run_count: sessionMessageCount,
      metadata: messages.metadataJson,
      source: messages.sourceJson,
      provider: messages.provider,
      agent_name: sessions.agentName,
      resume_url: chatGPTResumeUrl(actor),
      device_id: sessions.deviceId,
      sync_state: syncReceipts.state,
      sync_cursor: syncReceipts.cursor,
      sync_confirmed_at: syncReceipts.confirmedAt,
      sync_attempted_at: syncReceipts.attemptedAt,
      sync_last_error: syncReceipts.lastError,
    })
    .from(sessions)
    .leftJoin(messages, eq(messages.id, latestMessage))
    .leftJoin(projects, eq(projects.id, sessions.projectId))
    .leftJoin(syncReceipts, eq(syncReceipts.sessionId, sessions.id))
    .where(and(eq(sessions.taskId, id),visibleSessionsFilter(actor)))
    .orderBy(desc(sessions.lastMessageAt), desc(sessions.createdAt), desc(sessions.id))
    .limit(limit).offset((page - 1) * limit);

  const taskProjectIds = new Set(task.project_ids);

  const sessionsOut = sessionRows.map((s): TaskSession => {
    const metadata = readJson(s.metadata), source = readJson(s.source);
    return {
      id: s.id,
      title: s.title,
      context_title: s.context_title,
      health: healthFor({ projectId: s.project_id, lastMessageAt: s.last_message_at }, taskProjectIds),
      run_count: s.run_count,
      hosted_machine: s.device_id ?? asString(metadata.device_id) ?? asString(source.device_id)
        ?? asString(metadata.merged_from_device) ?? asString(metadata.machine),
      agent_name: s.agent_name ?? asString(metadata.agent_name) ?? asString(source.agent_name) ?? s.provider,
      ...(s.resume_url ? {resume_url:s.resume_url} : {}),
      last_updated: s.last_message_at ? s.last_message_at.toISOString() : null,
      project_id: s.project_id,
      project_name: s.project_name,
      session_url: `/dashboard?session=${encodeURIComponent(s.id)}`,
      sync_state: (s.sync_state as TaskSession['sync_state']) ?? 'never',
      sync_cursor: s.sync_cursor ?? 0,
      sync_confirmed_at: s.sync_confirmed_at?.toISOString() ?? null,
      sync_attempted_at: s.sync_attempted_at?.toISOString() ?? null,
      sync_last_error: s.sync_last_error,
    };
  });

  const resourceRows = await db.select().from(taskResources).where(eq(taskResources.taskId, id)).orderBy(desc(taskResources.createdAt));
  const resources = resourceRows.map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    kind: r.kind,
    source: r.source,
    created_at: r.createdAt.toISOString(),
  }));

  const viewer_is_owner = actor.kind === 'user' && actor.userId === row.ownerUserId;
  return { viewer_is_owner, task, categories, projects: projectResult.list, sessions: sessionsOut, resources };
}

/** Compatibility history uses one visibility-checked read, without loading the task tree. */
export async function taskVersionList(actor: UiActor, id: string): Promise<TaskVersion[] | null> {
  // Access through one linked session does not grant access to historical snapshots.
  const allowed = actor.isAdmin ? undefined : and(eq(tasks.ownerUserId, actor.userId), sql`(
      ${taskVersions.changedFieldsJson}->'session_id' IS NULL OR
      ${taskVersions.changedFieldsJson} #>> '{session_id,after}' IN (
        ${db.select({id:sessions.id}).from(sessions).where(visibleSessionsFilter(actor))}
      )
    )`);
  const rows = await db.select({ version: taskVersions }).from(tasks)
    .leftJoin(taskVersions, and(eq(taskVersions.taskId, tasks.id), allowed))
    .where(and(eq(tasks.id, id), visibleTasksFilter(actor)))
    .orderBy(desc(taskVersions.createdAt), desc(taskVersions.id));
  if (!rows.length) return null;
  return rows.flatMap(({ version }) => version ? [{
    id: version.id,
    task_id: version.taskId,
    action: version.action,
    actor: version.actor,
    changed_fields: (version.changedFieldsJson ?? {}) as TaskVersion['changed_fields'],
    before_snapshot: (version.beforeSnapshotJson ?? null) as TaskVersion['before_snapshot'],
    after_snapshot: (version.afterSnapshotJson ?? null) as TaskVersion['after_snapshot'],
    reverted_version_id: version.revertedVersionId,
    created_at: version.createdAt.toISOString(),
  }] : []);
}
