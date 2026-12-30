import { visibleTasksFilter, visibleTopicsFilter } from '@/lib/board-access';
import { visibleSessionsFilter } from '@/lib/session-access';
import { chatGPTResumeUrl } from './chatgpt-session';
import { visibleProjectsFilter } from '@/lib/project-access';
import type { UiActor } from './ui-auth';
import { and, asc, count, desc, eq, isNotNull, max, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { messages, projects, sessions, sessionPresence, syncReceipts, taskProjects, taskResources, taskVersions, tasks, topics } from './schema';
import { boardIdFor, ensureBoard, inferredProjectSource, maintenanceTaskConflict } from './task-store';
import { sortTasks, type BoardView, type TaskDetail, type TaskItem, type TaskSession, type TaskSortKey, type SortDir, type TaskVersion } from './task-types';

/** Board reads use the same workspace scope as task search and direct links. */

interface TaskMeta {
  taskIds: Set<string>;
  topics: Map<string, string>;
  projects: Map<string, { id: string; display_name: string }>;
  projectIds: Map<string, string[]>;
  primaryProject: Map<string, string>;
  subtaskCount: Map<string, number>;
  sessionCount: Map<string, number>;
  maintenanceDevice: Map<string, string | null>;
  maintenanceProjects: Map<string, string[]>;
  turns: Map<string, number>;
  lastActivity: Map<string, Date | null>;
}

async function topicTitles(actor: UiActor): Promise<Map<string, string>> {
  const rows = await db.select({ id: topics.id, title: topics.title }).from(topics).where(visibleTopicsFilter(actor));
  return new Map(rows.map((r) => [r.id, r.title]));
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
  const rows = await db
    .select({ taskId: sessions.taskId, n: count(sessions.id),
      device: sql<string | null>`CASE WHEN COUNT(DISTINCT ${sessions.deviceId}) FILTER (WHERE NOT ${sessions.archived}) = 1
        AND BOOL_AND(${sessions.deviceId} IS NOT NULL) FILTER (WHERE NOT ${sessions.archived})
        THEN MIN(${sessions.deviceId}) FILTER (WHERE NOT ${sessions.archived}) END` })
    .from(sessions)
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of rows) {
    sessionCount.set(row.taskId!, Number(row.n));
    maintenanceDevice.set(row.taskId!, row.device);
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

  // A resumed session can heartbeat before its next message is imported.
  const actRows = await db
    .select({ taskId: sessions.taskId, last: max(sql<string>`GREATEST(COALESCE(${sessions.lastMessageAt}, ${sessions.updatedAt}), ${sessionPresence.seenAt})`) })
    .from(sessions)
    .leftJoin(sessionPresence, and(eq(sessionPresence.sessionId, sessions.id), ne(sessionPresence.state, 'closed')))
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of actRows) lastActivity.set(row.taskId!, row.last ? new Date(row.last) : null);
  return { sessionCount, maintenanceDevice, turns, lastActivity, firstActivity };
}

/** Roll each task's own turns up through its subtree. */
function rollupTurns(taskRows: typeof tasks.$inferSelect[], ownTurns: Map<string, number>, subtaskCount: Map<string, number>): Map<string, number> {
  const byParent = new Map<string, string[]>();
  for (const row of taskRows) {
    if (row.parentId) {
      const list = byParent.get(row.parentId) ?? [];
      list.push(row.id);
      byParent.set(row.parentId, list);
      subtaskCount.set(row.parentId, (subtaskCount.get(row.parentId) ?? 0) + 1);
    }
  }
  const memo = new Map<string, number>();
  const visit = (id: string): number => {
    if (memo.has(id)) return memo.get(id)!;
    let total = ownTurns.get(id) ?? 0;
    for (const child of byParent.get(id) ?? []) total += visit(child);
    memo.set(id, total);
    return total;
  };
  for (const row of taskRows) visit(row.id);
  return memo;
}

/** Aggregate only the visible tree. Imported messages may predate the task record. */
function rollupActivity(taskRows: typeof tasks.$inferSelect[], own: ReadonlyMap<string, Date | null>, first = false): Map<string, Date | null> {
  const byParent = new Map<string, string[]>();
  for (const row of taskRows) {
    if (row.parentId) {
      const list = byParent.get(row.parentId) ?? [];
      list.push(row.id);
      byParent.set(row.parentId, list);
    }
  }
  const memo = new Map<string, Date | null>();
  const visit = (id: string): Date | null => {
    if (memo.has(id)) return memo.get(id)!;
    let best = own.get(id) ?? null;
    for (const child of byParent.get(id) ?? []) {
      const c = visit(child);
      if (c && (!best || (first ? c < best : c > best))) best = c;
    }
    memo.set(id, best);
    return best;
  };
  for (const row of taskRows) visit(row.id);
  return memo;
}

async function buildTaskItem(row: typeof tasks.$inferSelect, meta: TaskMeta): Promise<TaskItem> {
  const projectIds = (meta.projectIds.get(row.id) ?? []).filter(id => meta.projects.has(id));
  const primaryId = meta.primaryProject.get(row.id);
  const project = primaryId ? (meta.projects.get(primaryId) ?? null) : null;
  const currentTurns = meta.turns.get(row.id) ?? 0;
  const expected = row.expectedTurns;
  return {
    id: row.id,
    parent_id: row.parentId && meta.taskIds.has(row.parentId) ? row.parentId : null,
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
    last_activity_at: meta.lastActivity.get(row.id)?.toISOString() ?? null,
    project,
    project_ids: projectIds,
    subtask_count: meta.subtaskCount.get(row.id) ?? 0,
    session_count: meta.sessionCount.get(row.id) ?? 0,
    maintenance_device_id: meta.maintenanceDevice.get(row.id) ?? null,
    maintenance_project_ids: meta.maintenanceProjects.get(row.id) ?? [],
    current_turns: currentTurns,
    progress: expected ? currentTurns / expected : null,
  };
}

export async function listBoard(actor: UiActor, sort: TaskSortKey = 'updated', dir?: SortDir): Promise<BoardView> {
  const board = await ensureBoard(boardIdFor(actor));
  const [topicRows, projectResult, links, counts, taskRows, maintenanceProjects] = await Promise.all([
    db.select().from(topics).where(and(eq(topics.archived, false),visibleTopicsFilter(actor))).orderBy(asc(topics.title)),
    projectMeta(actor),
    taskProjectLinks(actor),
    sessionCounts(actor, sort === 'started'),
    db.select().from(tasks).where(visibleTasksFilter(actor)),
    eligibleMaintenanceProjects(actor),
  ]);

  const meta: TaskMeta = {
    taskIds: new Set(taskRows.map(t => t.id)),
    topics: await topicTitles(actor),
    projects: projectResult.refs,
    projectIds: links.projectIds,
    primaryProject: links.primaryProject,
    subtaskCount: new Map(),
    sessionCount: counts.sessionCount,
    maintenanceDevice: counts.maintenanceDevice,
    maintenanceProjects,
    turns: counts.turns,
    lastActivity: counts.lastActivity,
  };
  meta.turns = rollupTurns(taskRows, counts.turns, meta.subtaskCount);
  meta.lastActivity = rollupActivity(taskRows, counts.lastActivity);

  const categories = topicRows.map((t) => {
    let open = 0;
    let completed = 0;
    for (const task of taskRows) {
      if (task.topicId !== t.id || (task.parentId && meta.taskIds.has(task.parentId))) continue;
      if (task.completed) completed += 1;
      else open += 1;
    }
    return { id: t.id, title: t.title, open_count: open, completed_count: completed };
  });

  const items = await Promise.all(taskRows.map((row) => buildTaskItem(row, meta)));
  if (sort === 'started') {
    for (const row of taskRows) {
      const activity = counts.firstActivity.get(row.id);
      if (!activity || row.createdAt < activity) counts.firstActivity.set(row.id, row.createdAt);
    }
    const starts = rollupActivity(taskRows, counts.firstActivity, true);
    for (const item of items) item.first_activity_at = starts.get(item.id)?.toISOString() ?? item.created_at;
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

async function latestMessageMeta(sessionId: string): Promise<{ metadata: Record<string, unknown>; source: Record<string, unknown>; provider: string | null }> {
  const [row] = await db
    .select({ metadataJson: messages.metadataJson, sourceJson: messages.sourceJson, provider: messages.provider })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(desc(messages.ordinal))
    .limit(1);
  return { metadata: readJson(row?.metadataJson), source: readJson(row?.sourceJson), provider: row?.provider ?? null };
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function taskDetail(actor: UiActor, id: string, includeVersions = false): Promise<TaskDetail | null> {
  const [row] = await db.select().from(tasks).where(and(eq(tasks.id, id),visibleTasksFilter(actor))).limit(1);
  if (!row) return null;

  const [topicRows, projectResult, links, counts, maintenanceProjects] = await Promise.all([
    db.select().from(topics).where(and(eq(topics.archived, false),visibleTopicsFilter(actor))).orderBy(asc(topics.title)),
    projectMeta(actor),
    taskProjectLinks(actor),
    sessionCounts(actor),
    eligibleMaintenanceProjects(actor,id),
  ]);

  const allTasks = await db.select().from(tasks).where(visibleTasksFilter(actor));
  const meta: TaskMeta = {
    taskIds: new Set(allTasks.map(t => t.id)),
    topics: await topicTitles(actor),
    projects: projectResult.refs,
    projectIds: links.projectIds,
    primaryProject: links.primaryProject,
    subtaskCount: new Map(),
    sessionCount: counts.sessionCount,
    maintenanceDevice: counts.maintenanceDevice,
    maintenanceProjects,
    turns: counts.turns,
    lastActivity: counts.lastActivity,
  };
  // Roll turns and last-activity up through the full subtree, so a task's
  // current_turns and last_activity_at include its subtasks' sessions too.
  meta.turns = rollupTurns(allTasks, counts.turns, meta.subtaskCount);
  meta.lastActivity = rollupActivity(allTasks, counts.lastActivity);
  const task = await buildTaskItem(row, meta);

  const categories = topicRows.map((t) => ({ id: t.id, title: t.title, open_count: 0, completed_count: 0 }));

  const sessionRows = await db
    .select({
      id: sessions.id,
      title: sessions.title,
      context_title: sessions.contextTitle,
      last_message_at: sessions.lastMessageAt,
      project_id: sessions.projectId,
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
    .leftJoin(syncReceipts, eq(syncReceipts.sessionId, sessions.id))
    .where(and(eq(sessions.taskId, id),visibleSessionsFilter(actor)))
    .orderBy(desc(sessions.lastMessageAt), desc(sessions.createdAt))
    .limit(500);

  const taskProjectIds = new Set(task.project_ids);

  const sessionsOut: TaskSession[] = [];
  for (const s of sessionRows) {
    const [run, latest, projectName] = await Promise.all([
      db.select({ n: count(messages.id) }).from(messages).where(eq(messages.sessionId, s.id)),
      latestMessageMeta(s.id),
      s.project_id ? projectNameFor(s.project_id) : Promise.resolve(null),
    ]);
    const hostedMachine = s.device_id ?? asString(latest.metadata.device_id) ?? asString(latest.source.device_id) ?? asString(latest.metadata.merged_from_device) ?? asString(latest.metadata.machine);
    const agentName = s.agent_name ?? asString(latest.metadata.agent_name) ?? asString(latest.source.agent_name) ?? latest.provider;
    sessionsOut.push({
      id: s.id,
      title: s.title,
      context_title: s.context_title,
      health: healthFor({ projectId: s.project_id, lastMessageAt: s.last_message_at }, taskProjectIds),
      run_count: Number(run[0]?.n ?? 0),
      hosted_machine: hostedMachine,
      agent_name: agentName,
      ...(s.resume_url ? {resume_url:s.resume_url} : {}),
      last_updated: s.last_message_at ? s.last_message_at.toISOString() : null,
      project_id: s.project_id,
      project_name: projectName,
      session_url: `/dashboard?session=${encodeURIComponent(s.id)}`,
      sync_state: (s.sync_state as TaskSession['sync_state']) ?? 'never',
      sync_cursor: s.sync_cursor ?? 0,
      sync_confirmed_at: s.sync_confirmed_at?.toISOString() ?? null,
      sync_attempted_at: s.sync_attempted_at?.toISOString() ?? null,
      sync_last_error: s.sync_last_error,
    });
  }

  // Access through one linked session does not grant access to historical snapshots.
  const versionRows = !includeVersions || (!actor.isAdmin && row.ownerUserId !== actor.userId) ? [] : await db.select().from(taskVersions)
    .where(and(eq(taskVersions.taskId, id), actor.isAdmin ? undefined : sql`(
      ${taskVersions.changedFieldsJson}->'session_id' IS NULL OR
      ${taskVersions.changedFieldsJson} #>> '{session_id,after}' IN (
        ${db.select({id:sessions.id}).from(sessions).where(visibleSessionsFilter(actor))}
      )
    )`))
    .orderBy(desc(taskVersions.createdAt), desc(taskVersions.id));
  const versions: TaskVersion[] = versionRows.map((version) => ({
    id: version.id,
    task_id: version.taskId,
    action: version.action,
    actor: version.actor,
    changed_fields: (version.changedFieldsJson ?? {}) as TaskVersion['changed_fields'],
    before_snapshot: (version.beforeSnapshotJson ?? null) as TaskVersion['before_snapshot'],
    after_snapshot: (version.afterSnapshotJson ?? null) as TaskVersion['after_snapshot'],
    reverted_version_id: version.revertedVersionId,
    created_at: version.createdAt.toISOString(),
  }));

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
  return { viewer_is_owner, task, categories, projects: projectResult.list, sessions: sessionsOut, resources, ...(includeVersions ? {versions} : {}) };
}

async function projectNameFor(projectId: string): Promise<string | null> {
  const [row] = await db.select({ name: projects.displayName }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return row?.name ?? null;
}
