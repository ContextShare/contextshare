import { visibleTasksFilter, visibleTopicsFilter } from '@/lib/board-access';
import { visibleSessionsFilter } from '@/lib/session-access';
import { visibleProjectsFilter } from '@/lib/project-access';
import type { UiActor } from './ui-auth';
import { and, asc, count, desc, eq, isNotNull, max, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { messages, projects, sessions, sessionPresence, syncReceipts, taskProjects, taskResources, taskVersions, tasks, topics } from './schema';
import { boardIdFor, ensureBoard } from './task-store';
import { assignedAgent } from './task-launch';
import { sortTasks, type BoardView, type TaskDetail, type TaskItem, type TaskSession, type TaskSortKey, type SortDir, type TaskVersion } from './task-types';

/** Board reads use the same workspace scope as task search and direct links. */

interface TaskMeta {
  owner?: string;
  assigned: Set<string>;
  taskIds: Set<string>;
  topics: Map<string, string>;
  projects: Map<string, { id: string; display_name: string }>;
  projectIds: Map<string, string[]>;
  primaryProject: Map<string, string>;
  subtaskCount: Map<string, number>;
  sessionCount: Map<string, number>;
  turns: Map<string, number>;
  lastActivity: Map<string, Date | null>;
}

async function topicTitles(actor: UiActor): Promise<Map<string, string>> {
  const rows = await db.select({ id: topics.id, title: topics.title }).from(topics).where(visibleTopicsFilter(actor));
  return new Map(rows.map((r) => [r.id, r.title]));
}

async function projectMeta(actor: UiActor): Promise<{ refs: Map<string, { id: string; display_name: string }>; list: Array<{ id: string; display_name: string; canonical_key: string }> }> {
  const rows = await db.select({ id: projects.id, display_name: projects.displayName, canonical_key: projects.canonicalKey }).from(projects).where(visibleProjectsFilter(actor)).orderBy(asc(projects.displayName));
  const refs = new Map(rows.map((r) => [r.id, { id: r.id, display_name: r.display_name }]));
  return { refs, list: rows.map((r) => ({ id: r.id, display_name: r.display_name, canonical_key: r.canonical_key })) };
}

async function taskProjectLinks(): Promise<{ projectIds: Map<string, string[]>; primaryProject: Map<string, string> }> {
  const rows = await db.select().from(taskProjects);
  const projectIds = new Map<string, string[]>();
  const primaryProject = new Map<string, string>();
  for (const row of rows) {
    const list = projectIds.get(row.taskId) ?? [];
    list.push(row.projectId);
    projectIds.set(row.taskId, list);
    if (row.isPrimary) primaryProject.set(row.taskId, row.projectId);
  }
  return { projectIds, primaryProject };
}

async function sessionCounts(actor: UiActor) {
  const assigned = new Set<string>();
  const sessionCount = new Map<string, number>();
  const turns = new Map<string, number>();
  const lastActivity = new Map<string, Date | null>();
  const rows = await db
    .select({ taskId: sessions.taskId, n: count(sessions.id), agent: sql<boolean>`bool_or(${assignedAgent})` })
    .from(sessions)
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of rows) sessionCount.set(row.taskId!, Number(row.n));
  for (const row of rows) if (row.agent) assigned.add(row.taskId!);

  const turnRows = await db
    .select({ taskId: sessions.taskId, n: count(messages.id) })
    .from(sessions)
    .leftJoin(messages, eq(messages.sessionId, sessions.id))
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of turnRows) turns.set(row.taskId!, Number(row.n));

  // A resumed session can heartbeat before its next message is imported.
  const actRows = await db
    .select({ taskId: sessions.taskId, last: max(sql<string>`GREATEST(COALESCE(${sessions.lastMessageAt}, ${sessions.updatedAt}), ${sessionPresence.seenAt})`) })
    .from(sessions)
    .leftJoin(sessionPresence, and(eq(sessionPresence.sessionId, sessions.id), ne(sessionPresence.state, 'closed')))
    .where(and(isNotNull(sessions.taskId),visibleSessionsFilter(actor)))
    .groupBy(sessions.taskId);
  for (const row of actRows) lastActivity.set(row.taskId!, row.last ? new Date(row.last) : null);
  return { sessionCount, turns, lastActivity, assigned };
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

/** Roll each task's own last-activity up through its subtree (max timestamp). */
function rollupLastActivity(taskRows: typeof tasks.$inferSelect[], own: Map<string, Date | null>): Map<string, Date | null> {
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
      if (c && (!best || c.getTime() > best.getTime())) best = c;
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
    can_launch: !!meta.owner && row.ownerUserId === meta.owner && !row.completed && !meta.assigned.has(row.id),
    current_turns: currentTurns,
    progress: expected ? currentTurns / expected : null,
  };
}

export async function listBoard(actor: UiActor, sort: TaskSortKey = 'updated', dir?: SortDir): Promise<BoardView> {
  const board = await ensureBoard(boardIdFor(actor));
  const [topicRows, projectResult, links, counts, taskRows] = await Promise.all([
    db.select().from(topics).where(and(eq(topics.archived, false),visibleTopicsFilter(actor))).orderBy(asc(topics.title)),
    projectMeta(actor),
    taskProjectLinks(),
    sessionCounts(actor),
    db.select().from(tasks).where(visibleTasksFilter(actor)),
  ]);

  const meta: TaskMeta = {
    taskIds: new Set(taskRows.map(t => t.id)),
    owner: actor.kind === 'user' ? actor.userId : undefined, assigned: counts.assigned,
    topics: await topicTitles(actor),
    projects: projectResult.refs,
    projectIds: links.projectIds,
    primaryProject: links.primaryProject,
    subtaskCount: new Map(),
    sessionCount: counts.sessionCount,
    turns: counts.turns,
    lastActivity: counts.lastActivity,
  };
  meta.turns = rollupTurns(taskRows, counts.turns, meta.subtaskCount);
  meta.lastActivity = rollupLastActivity(taskRows, counts.lastActivity);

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
  return {
    board: { id: board.id, name: board.name },
    categories,
    projects: projectResult.list,
    tasks: sortTasks(items, sort, dir),
  };
}

function healthFor(session: { projectId: string | null; lastMessageAt: Date | null }, taskPrimaryProjectId: string | null): TaskSession['health'] {
  const staleMs = 30 * 24 * 60 * 60 * 1000;
  if (!session.lastMessageAt || Date.now() - session.lastMessageAt.getTime() > staleMs) return 'stale';
  if (taskPrimaryProjectId && session.projectId && session.projectId !== taskPrimaryProjectId) return 'drift';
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

export async function taskDetail(actor: UiActor, id: string): Promise<TaskDetail | null> {
  const [row] = await db.select().from(tasks).where(and(eq(tasks.id, id),visibleTasksFilter(actor))).limit(1);
  if (!row) return null;

  const [topicRows, projectResult, links, counts] = await Promise.all([
    db.select().from(topics).where(and(eq(topics.archived, false),visibleTopicsFilter(actor))).orderBy(asc(topics.title)),
    projectMeta(actor),
    taskProjectLinks(),
    sessionCounts(actor),
  ]);

  const allTasks = await db.select().from(tasks).where(visibleTasksFilter(actor));
  const meta: TaskMeta = {
    taskIds: new Set(allTasks.map(t => t.id)),
    owner: actor.kind === 'user' ? actor.userId : undefined, assigned: counts.assigned,
    topics: await topicTitles(actor),
    projects: projectResult.refs,
    projectIds: links.projectIds,
    primaryProject: links.primaryProject,
    subtaskCount: new Map(),
    sessionCount: counts.sessionCount,
    turns: counts.turns,
    lastActivity: counts.lastActivity,
  };
  // Roll turns and last-activity up through the full subtree, so a task's
  // current_turns and last_activity_at include its subtasks' sessions too.
  meta.turns = rollupTurns(allTasks, counts.turns, meta.subtaskCount);
  meta.lastActivity = rollupLastActivity(allTasks, counts.lastActivity);
  const task = await buildTaskItem(row, meta);

  const categories = topicRows.map((t) => ({ id: t.id, title: t.title, open_count: 0, completed_count: 0 }));

  const sessionRows = await db
    .select({
      id: sessions.id,
      title: sessions.title,
      context_title: sessions.contextTitle,
      external_key: sessions.externalKey,
      owner: sessions.ownerUserId,
      archived: sessions.archived,
      sessionClass: sessions.sessionClass,
      last_message_at: sessions.lastMessageAt,
      project_id: sessions.projectId,
      agent_name: sessions.agentName,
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

  const primaryProjectId = meta.primaryProject.get(id) ?? null;

  const sessionsOut: TaskSession[] = [];
  for (const s of sessionRows) {
    const [run, latest, projectName] = await Promise.all([
      db.select({ n: count(messages.id) }).from(messages).where(eq(messages.sessionId, s.id)),
      latestMessageMeta(s.id),
      s.project_id ? projectNameFor(s.project_id) : Promise.resolve(null),
    ]);
    const hostedMachine = s.device_id ?? asString(latest.metadata.device_id) ?? asString(latest.source.device_id) ?? asString(latest.metadata.merged_from_device) ?? asString(latest.metadata.machine);
    const agentName = s.agent_name ?? asString(latest.metadata.agent_name) ?? asString(latest.source.agent_name) ?? latest.provider;
    const active = !s.archived && s.sessionClass !== 'group';
    const owned = actor.kind === 'user' && s.owner === actor.userId;
    // Older imports may have a native thread but no PCP owner. A desktop link
    // grants no access to the server-side continuation API.
    const legacy = actor.kind === 'user' && actor.isAdmin && !s.owner && s.sessionClass === 'unattributed';
    const key = s.external_key?.match(/^([^:]+):codex:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i);
    const native = active && (owned || legacy) && agentName === 'codex' && key && key[1] === hostedMachine
      ? key[2].toLowerCase() : null;
    sessionsOut.push({
      id: s.id,
      title: s.title,
      context_title: s.context_title,
      external_key: s.external_key,
      health: healthFor({ projectId: s.project_id, lastMessageAt: s.last_message_at }, primaryProjectId),
      run_count: Number(run[0]?.n ?? 0),
      hosted_machine: hostedMachine,
      codex_thread_id: native,
      can_copy_resume: active && owned && row.ownerUserId === actor.userId,
      agent_name: agentName,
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
  const versionRows = !actor.isAdmin && row.ownerUserId !== actor.userId ? [] : await db.select().from(taskVersions)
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

  return { task, categories, projects: projectResult.list, sessions: sessionsOut, resources, versions };
}

async function projectNameFor(projectId: string): Promise<string | null> {
  const [row] = await db.select({ name: projects.displayName }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return row?.name ?? null;
}
