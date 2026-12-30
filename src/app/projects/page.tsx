'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { TASK_SORT_KEYS } from '@/lib/task-types';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { UnassignedWarning } from '@/components/projects/unassigned-warning';
import { SiteNav } from '@/components/site-nav';
import { useLiveRefresh } from '@/components/presence';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { fetchSignedInUser, SignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import type { BoardView, SortDir, TaskItem, TaskSortKey } from '@/lib/task-types';
import { BoardToolbar } from '@/components/tasks/board/board-toolbar';
import { BoardGroups, TaskBranch, UNASSIGNED_GROUP_KEY } from '@/components/tasks/board/board-groups';
import { BoardColumns, BoardTable } from '@/components/tasks/board/board-columns';
import { splitBranches, isDescendant, siblingKey } from '@/components/tasks/board/forest';
import type { CreateProjectInput, DropZone, RowContext, ViewMode } from '@/components/tasks/board/types';
import { TaskDetailDrawer } from '@/components/tasks/detail/task-detail-drawer';
import { CreatedTaskNotice, useTaskCreation } from '@/components/tasks/create-task-modal';

const PAGE_SIZE = 30;

type Selection = { kind: 'task'; id: string } | { kind: 'category'; id: string | null } | null;

function Pager({ total, page, pages, onPage }: { total: number; page: number; pages: number; onPage: (p: number) => void }) {
  if (total === 0) return null;
  return (
    <div className="mt-3 flex items-center justify-between text-sm text-slate-500 dark:text-slate-400">
      <span>{total} task{total === 1 ? '' : 's'}</span>
      <div className="flex items-center gap-2">
        <button className="rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page" type="button"><ChevronLeft size={16} /></button>
        <span>{page} of {pages}</span>
        <button className="rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page" type="button"><ChevronRight size={16} /></button>
      </div>
    </div>
  );
}

/** The Asana-like sprint board: grouped/flat tasks with selection, inline edits and drag & drop. */
export default function ProjectsPage() {
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [board, setBoard] = useState<BoardView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const query = useSearchParams();
  const requested = TASK_SORT_KEYS.find(key => key === query.get('sort'));
  const sort = requested ?? 'updated';
  const direction = query.get('dir');
  const dir:SortDir = requested && (direction === 'asc' || direction === 'desc')
    ? direction : sort === 'started' ? 'asc' : 'desc';
  const request = useRef(0);
  const [view, setView] = useState<ViewMode>('list');
  const [page, setPage] = useState(1);
  const [archivedPage, setArchivedPage] = useState(1);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);

  const rows = useRef<HTMLElement>(null);
  const editing = () => !!rows.current?.querySelector('input:focus,textarea:focus,select:focus,[contenteditable]:focus');
  const load = useCallback(async (sortKey: TaskSortKey, dirValue: SortDir, signal?: AbortSignal) => {
    if (signal && editing()) return;
    const current = signal ? request.current : ++request.current;
    if (!signal) setLoading(true);
    try {
      const res = await fetch(`/api/v1/tasks?sort=${encodeURIComponent(sortKey)}&dir=${encodeURIComponent(dirValue)}`, { headers: uiAuthHeaders(), cache: 'no-store', redirect: 'error', signal });
      const data = await readJsonResponse(res, { consequence: 'Unable to load tasks', moduleProcess: 'tasks board / list request', fallbackCause: 'tasks endpoint did not return JSON' });
      if (current !== request.current || signal?.aborted) return;
      if (!res.ok || data.error) {
        if ([401,403].includes(res.status)) {
          setBoard(null);
          setSelection(null);
        } else if (signal) return;
        setError(data.error || 'Unable to load tasks: tasks board / list request - request was rejected');
        return;
      }
      // Live sorting can move an inline editor to a different group or page.
      if (signal && editing()) return;
      setBoard(data as BoardView);
      if (!signal) setError('');
      return true;
    } catch (err) {
      if (signal || current !== request.current) return;
      setError(diagnosticMessage({ consequence: 'Unable to load tasks', moduleProcess: 'tasks board / list request', cause: errorCause(err) }));
    } finally {
      if (!signal && current === request.current) setLoading(false);
    }
  }, []);

  useLiveRefresh('tasks', !!user && !!board && !loading && !draggedId, signal => load(sort, dir, signal));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const u = await fetchSignedInUser();
      if (cancelled) return;
      if (!u) {
        window.location.replace('/login?next=' + encodeURIComponent('/projects' + window.location.search));
        return;
      }
      setUser(u);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    setPage(1);
    setArchivedPage(1);
    void load(sort, dir);
  }, [load, user, sort, dir]);


  async function mutate(url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, consequence: string): Promise<boolean> {
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() },
        body: JSON.stringify(body),
      });
      const data = await readJsonResponse(res, { consequence, moduleProcess: 'tasks board / mutation', fallbackCause: 'task endpoint did not return JSON' });
      if (!res.ok || data.error) {
        setError(data.error || `${consequence}: tasks board / mutation - request was rejected`);
        return false;
      }
      setError('');
      await load(sort, dir);
      return true;
    } catch (err) {
      setError(diagnosticMessage({ consequence, moduleProcess: 'tasks board / mutation', cause: errorCause(err) }));
      return false;
    }
  }

  async function toggleCompleted(task: TaskItem) {
    await mutate(`/api/v1/tasks/${encodeURIComponent(task.id)}`, 'PATCH', { completed: !task.completed }, 'Unable to update task');
  }

  async function renameTask(task: TaskItem, title: string) {
    await mutate(`/api/v1/tasks/${encodeURIComponent(task.id)}`, 'PATCH', { title }, 'Unable to update task');
  }

  async function setDue(task: TaskItem, due: string | null) {
    await mutate(`/api/v1/tasks/${encodeURIComponent(task.id)}`, 'PATCH', { due_at: due }, 'Unable to update task');
  }

  async function setPriority(task: TaskItem, priority: number | null) {
    await mutate(`/api/v1/tasks/${encodeURIComponent(task.id)}`, 'PATCH', { priority }, 'Unable to update task');
  }

  async function setProjects(task: TaskItem, projectIds: string[], primaryId: string | null) {
    await mutate(`/api/v1/tasks/${encodeURIComponent(task.id)}/projects`, 'PATCH', { project_ids: projectIds, primary_project_id: primaryId }, 'Unable to set task projects');
  }

  async function createProject(input: CreateProjectInput): Promise<string | null> {
    try {
      const body: Record<string, unknown> = { display_name: input.name };
      if (input.remote) body.git_remotes = [input.remote];
      if (input.deviceId && input.deviceKind && input.directory) {
        body.workspace = { device_id: input.deviceId, device_kind: input.deviceKind, directory: input.directory };
      }
      const res = await fetch('/api/v1/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() }, body: JSON.stringify(body) });
      const data = await readJsonResponse(res, { consequence: 'Unable to create project', moduleProcess: 'tasks board / create project', fallbackCause: 'projects endpoint did not return JSON' });
      if (!res.ok || data.error) { setError(data.error || 'Unable to create project: tasks board / create project - request was rejected'); return null; }
      return data.project?.id ?? null;
    } catch (err) {
      setError(diagnosticMessage({ consequence: 'Unable to create project', moduleProcess: 'tasks board / create project', cause: errorCause(err) }));
      return null;
    }
  }

  const { creation, dialog } = useTaskCreation(task => {
    const parent = task.parent_id;
    if (parent) setCollapsed(current => ({ ...current, [parent]: false }));
    void load(sort, dir);
  }, board);

  function addTaskUnderSelection() {
    if (!selection || selection.id === null) return creation.open({ kind: 'root' });
    const rows = selection.kind === 'task' ? board?.tasks : board?.categories;
    const target = rows?.find(row => row.id === selection.id);
    if (!target) {
      setError('Unable to create a task on the board. The selected destination is no longer available.');
      return;
    }
    creation.open({ kind: selection.kind, id: target.id, title: target.title });
  }

  function addCategory() {
    const title = window.prompt('Category title');
    if (title === null) return;
    void mutate('/api/v1/topics', 'POST', { title }, 'Unable to create category');
  }

  async function renameCategory(categoryId: string, title: string) {
    await mutate(`/api/v1/topics/${encodeURIComponent(categoryId)}/rename`, 'POST', { title }, 'Unable to rename category');
  }

  function toggleSelect(sel: Selection) {
    setSelection((prev) => (prev?.kind === sel?.kind && prev?.id === sel?.id ? null : sel));
  }

  function openTask(task: TaskItem) {
    setSelection({ kind: 'task', id: task.id });
  }

  function handleDragStart(task: TaskItem) {
    setDraggedId(task.id);
  }

  function handleDragEnd() {
    setDraggedId(null);
  }

  async function handleDropCategory(dragged: string, categoryId: string | null) {
    const task = board?.tasks.find((t) => t.id === dragged);
    if (!task) return;
    if (task.topic_id === categoryId && task.parent_id === null) return;
    await mutate(`/api/v1/tasks/${encodeURIComponent(dragged)}`, 'PATCH', { topic_id: categoryId, parent_id: null }, 'Unable to update task');
  }

  async function handleDropOnTask(dragged: string, target: TaskItem, zone: DropZone) {
    if (dragged === target.id || !board) return;
    if (isDescendant(board.tasks, dragged, target.id)) return;
    const source = board.tasks.find((t) => t.id === dragged);
    if (!source) return;

    if (zone === 'child') {
      if (source.parent_id === target.id) return;
      await mutate(`/api/v1/tasks/${encodeURIComponent(dragged)}`, 'PATCH', { parent_id: target.id }, 'Unable to update task');
      return;
    }

    const targetKey = siblingKey(target);
    if (siblingKey(source) !== targetKey) {
      const patch = target.parent_id
        ? { parent_id: target.parent_id }
        : { topic_id: target.topic_id, parent_id: null as string | null };
      await mutate(`/api/v1/tasks/${encodeURIComponent(dragged)}`, 'PATCH', patch, 'Unable to update task');
      return;
    }

    const siblings = board.tasks.filter((t) => siblingKey(t) === targetKey && t.id !== dragged);
    const idx = siblings.findIndex((t) => t.id === target.id);
    if (idx < 0) return;
    const neighbor = zone === 'before' ? siblings[idx - 1] : siblings[idx + 1];
    const position = neighbor ? (neighbor.position + target.position) / 2 : target.position + (zone === 'before' ? -1 : 1);
    if (position === source.position) return;
    await mutate(`/api/v1/tasks/${encodeURIComponent(dragged)}`, 'PATCH', { position }, 'Unable to update task');
  }

  function handleToggleCollapsed(task: TaskItem) {
    setCollapsed((prev) => ({ ...prev, [task.id]: !(prev[task.id] ?? true) }));
  }

  function handleSortChange(sortKey: TaskSortKey, dirValue: SortDir) {
    const url = new URL(window.location.href);
    url.searchParams.set('sort', sortKey);
    url.searchParams.set('dir', dirValue);
    window.history.replaceState(null, '', url);
  }

  function handleViewChange(v: ViewMode) {
    setView(v);
    setPage(1);
    setArchivedPage(1);
  }

  async function handleRenameBoard(name: string) {
    await mutate('/api/v1/tasks/board', 'PATCH', { name }, 'Unable to rename board');
  }

  const tasks = board?.tasks ?? [];
  const {activeTasks,archivedTasks,activeForest,archivedForest}=splitBranches(tasks, sort === 'started');
  const activePages = Math.max(1, Math.ceil(activeForest.roots.length / PAGE_SIZE));
  const activeSafePage = Math.min(Math.max(1, page), activePages);
  const activePageTasks = activeForest.roots.slice((activeSafePage - 1) * PAGE_SIZE, activeSafePage * PAGE_SIZE);

  const archivedPages = Math.max(1, Math.ceil(archivedForest.roots.length / PAGE_SIZE));
  const archivedSafePage = Math.min(Math.max(1, archivedPage), archivedPages);
  const archivedPageTasks = archivedForest.roots.slice((archivedSafePage - 1) * PAGE_SIZE, archivedSafePage * PAGE_SIZE);

  const selectedId = selection?.kind === 'task' ? selection.id : null;
  const selectedKey = selection?.kind === 'category' ? (selection.id ?? UNASSIGNED_GROUP_KEY) : null;

  const ctx: RowContext = {
    projects: board?.projects ?? [],
    draggedId,
    onToggleCompleted: toggleCompleted,
    onRename: renameTask,
    onSetDue: setDue,
    onSetPriority: setPriority,
    onSetProjects: setProjects,
    onCreateProject: createProject,
    onSelect: (task) => toggleSelect({ kind: 'task', id: task.id }),
    onOpen: openTask,
    onToggleCollapsed: handleToggleCollapsed,
    onDragStart: handleDragStart,
    onDragEnd: handleDragEnd,
    onDropOnTask: handleDropOnTask,
  };

  return (
    <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
      <SiteNav />
      <div className="flex items-start">
      <section ref={rows} className="min-w-0 flex-1 px-4 py-8 sm:px-6">
        {!user ? (
          <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
            <Loader2 size={16} className="animate-spin" /> Loading board...
          </p>
        ) : (
          <>
            {board && <UnassignedWarning tasks={board.tasks} />}
            {error && (
              <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{error}</div>
            )}
            {loading && !board ? (
              <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                <Loader2 size={16} className="animate-spin" /> Loading tasks...
              </p>
            ) : board ? (
              <div className="flex items-start">
                <div className="min-w-0 flex-1">
                  <BoardToolbar
                    boardName={board.board.name}
                    view={view}
                    sort={sort}
                    dir={dir}
                    onRenameBoard={handleRenameBoard}
                    onAddCategory={addCategory}
                    onAddTask={addTaskUnderSelection}
                    onViewChange={handleViewChange}
                    onSortChange={handleSortChange}
                  />
                  {creation.created && !creation.created.parent_id && <CreatedTaskNotice task={creation.created} />}
                  {tasks.length === 0 ? (
                    <p className="text-sm text-slate-500 dark:text-slate-400">No tasks yet.</p>
                  ) : (
                    <BoardColumns key={board.board.id} storageKey={`pcp_board_columns:${user.user_id}:${board.board.id}`}>
                      <BoardTable chronological={sort === 'started'}>
                        <div className="space-y-1">
                          {view === 'list' ? (
                            activeTasks.length === 0 ? (
                              <p className="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">No active tasks.</p>
                            ) : (
                              activePageTasks.map((t) => <TaskBranch key={t.id} item={t} depth={0} children={activeForest.children} collapsedMap={collapsed} selectedId={selectedId} ctx={ctx} />)
                            )
                          ) : (
                            <BoardGroups
                              view={view}
                              chronological={sort === 'started'}
                              forest={activeForest}
                              allTasks={activeTasks}
                              categories={board.categories}
                              collapsedMap={collapsed}
                              selectedId={selectedId}
                              selectedKey={selectedKey}
                              ctx={ctx}
                              onSelectCategory={(categoryId) => toggleSelect({ kind: 'category', id: categoryId })}
                              onRenameCategory={renameCategory}
                              onDropCategory={handleDropCategory}
                            />
                          )}
                        </div>
                      </BoardTable>
                      {view === 'list' && <Pager total={activeForest.roots.length} page={activeSafePage} pages={activePages} onPage={setPage} />}

                      {archivedTasks.length > 0 && (
                        <details className="mt-6 rounded-md bg-white pb-3 ring-1 ring-inset ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
                          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                            Archived ({archivedTasks.length})
                          </summary>
                          <BoardTable chronological={sort === 'started'}>
                            <div className="space-y-1">
                              {view === 'list' ? (
                                archivedPageTasks.map((t) => <TaskBranch key={t.id} item={t} depth={0} children={archivedForest.children} collapsedMap={collapsed} selectedId={selectedId} ctx={ctx} />)
                              ) : (
                                <BoardGroups
                                  view={view}
                                  chronological={sort === 'started'}
                                  forest={archivedForest}
                                  allTasks={archivedTasks}
                                  categories={board.categories}
                                  collapsedMap={collapsed}
                                  selectedId={selectedId}
                                  selectedKey={selectedKey}
                                  ctx={ctx}
                                  onSelectCategory={(categoryId) => toggleSelect({ kind: 'category', id: categoryId })}
                                  onRenameCategory={renameCategory}
                                  onDropCategory={handleDropCategory}
                                />
                              )}
                            </div>
                          </BoardTable>
                          {view === 'list' && <Pager total={archivedForest.roots.length} page={archivedSafePage} pages={archivedPages} onPage={setArchivedPage} />}
                        </details>
                      )}
                    </BoardColumns>
                  )}
                </div>
              </div>
            ) : null}
          </>
        )}
      </section>
      {selection?.kind === 'task' && (
        <TaskDetailDrawer
          id={selection.id}
          creation={creation}
          onClose={() => setSelection(null)}
          onDeleted={() => {
            setSelection(null);
            void load(sort, dir);
          }}
        />
      )}
      </div>
      {board && dialog}
    </main>
  );
}
