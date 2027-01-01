'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Folder, GitBranch, Inbox, Pencil, Settings } from 'lucide-react';
import { touchTarget } from '@cdk/touch-card';
import type { TaskCategory, TaskItem } from '@/lib/task-types';
import { activityGroups, groupRows } from '@/lib/activity-groups';
import { projectLabels } from '@/components/projects/assignment-options';
import { RenameButton } from '@/components/inline-rename';
import { useLights } from '@/components/presence';
import { buildForest, visibleSessionCount, type Forest } from './forest';
import { TaskRow } from './task-row';
import type { RowContext, ViewMode } from './types';

/** Sentinel for the "Unassigned" pseudo-category (which has no topic id). */
export const UNASSIGNED_GROUP_KEY = '__unassigned__';

type TreeState = {
  collapsed: Record<string, boolean>;
  selectedId: string | null;
  rowProps: RowContext;
};

/** Flat pages and groups share the same branch expansion, counts and row actions. */
export function TaskTree({ forest, state, depth = 0 }: { forest: Forest; state: TreeState; depth?: number }) {
  const { roots, children } = forest;
  return <>
    {roots.map(task => {
      const collapsed = state.collapsed[task.id] ?? true;
      const subtasks = children.get(task.id);
      return <Fragment key={task.id}>
        <TaskRow {...state.rowProps} task={task} depth={depth} selected={state.selectedId === task.id}
          hasChildren={!!subtasks} collapsed={collapsed} sessionCount={visibleSessionCount(task, children, collapsed)} />
        {!collapsed && subtasks && <TaskTree forest={{ roots: subtasks, children }} state={state} depth={depth + 1} />}
      </Fragment>;
    })}
  </>;
}

type CategoryActions = {
  selectedKey: string | null;
  onSelectCategory: (categoryId: string | null) => void;
  onRenameCategory: (categoryId: string, title: string) => void;
  onDropCategory: (draggedId: string, categoryId: string | null) => void;
};

function GroupSummary({ id, title, count, draggedId, category }: {
  id: string;
  title: string;
  count: number;
  draggedId: string | null;
  category?: CategoryActions;
}) {
  const [over, setOver] = useState(false);
  const categoryId = id === UNASSIGNED_GROUP_KEY ? null : id;
  const Icon = !category ? GitBranch : categoryId === null ? Inbox : Folder;
  const hovering = over && !!category && !!draggedId;

  return (
    <summary
      className={`${touchTarget} flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 hover:bg-slate-100 max-lg:px-1.5 max-lg:py-1 dark:hover:bg-slate-800 ${category?.selectedKey === id || hovering ? 'ring-2 ring-inset ring-sky-400' : ''}`}
      onClick={() => category?.onSelectCategory(categoryId)}
      onDragOver={(e) => {
        if (!category || !draggedId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!category || !draggedId) return;
        e.preventDefault();
        setOver(false);
        category.onDropCategory(e.dataTransfer.getData('text/plain') || draggedId, categoryId);
      }}
    >
      <ChevronRight size={14} className="shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
      <Icon size={14} className="shrink-0 text-slate-400" />
      {category && categoryId !== null ? (
        <RenameButton label="Category name" value={title} save={next => category.onRenameCategory(categoryId, next)}
          className="flex-1 border-sky-400 px-2 py-0.5 text-sm font-semibold max-lg:min-h-11 max-lg:text-base dark:bg-slate-950"
          buttonClassName={touchTarget + ' group/rename inline-flex min-w-0 flex-1 items-center gap-1 text-left'}>
          <span className="min-w-0 text-sm font-semibold text-slate-900 hover:underline max-lg:[overflow-wrap:anywhere] lg:truncate dark:text-slate-100">{title}</span>
          <Pencil size={12} className="shrink-0 text-slate-400 transition-opacity group-hover/rename:opacity-100 lg:opacity-0" />
        </RenameButton>
      ) : (
        <span className="min-w-0 text-sm font-semibold text-slate-900 max-lg:[overflow-wrap:anywhere] lg:truncate dark:text-slate-100">{title}</span>
      )}
      <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
        {count} task{count === 1 ? '' : 's'}
      </span>
      {hovering && <span className="shrink-0 text-xs text-sky-500">Drop to move</span>}
      {!category && <Link
        href={'/projects/' + encodeURIComponent(id) + '#definition'}
        prefetch={false}
        aria-label={'Project settings for ' + title}
        title={'Project settings for ' + title}
        className={touchTarget + ' sticky right-2 ml-auto inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-white text-slate-600 hover:bg-sky-100 hover:text-sky-900 focus-visible:ring-2 focus-visible:ring-sky-500 lg:-my-2 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-sky-900 dark:hover:text-sky-100'}
        onClick={event => event.stopPropagation()}>
        <Settings size={17} aria-hidden />
      </Link>}
    </summary>
  );
}

/** Grouped (category or project) rendering of the given tasks. */
export function BoardGroups(props: CategoryActions & {
  view: Exclude<ViewMode, 'list'>;
  chronological?: boolean;
  forest: Forest;
  categories: TaskCategory[];
  allTasks: TaskItem[];
  state: TreeState;
}) {
  const { forest, state } = props;

  const lights = useLights();
  const category = props.view === 'category';
  const labels = category ? undefined : projectLabels(state.rowProps.projects);
  const definitions = category
    ? [...props.categories, { id: UNASSIGNED_GROUP_KEY, title: 'Unassigned' }]
    : state.rowProps.projects.map(p => ({ id: p.id, title: labels?.get(p.id) ?? p.display_name }));
  const categoryKey = (task: TaskItem) => task.topic_id ?? UNASSIGNED_GROUP_KEY;
  const rootsByCategory = category && groupRows(forest.roots, categoryKey);
  const groups = activityGroups(definitions, props.allTasks,
    task => category ? [categoryKey(task)] : task.project_ids,
    task => Math.max(task.last_activity_at ? Date.parse(task.last_activity_at) : -Infinity, lights.taskSeenAt[task.id] ?? -Infinity))
    .filter(group => category || group.items.length);
  if (!groups.length) {
    return <p className="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">
      No tasks in this section have a project.
    </p>;
  }
  return (
    <div className="space-y-3">
      {groups.map(group => {
        // A child with its own project must remain visible when the parent is
        // unassigned or belongs elsewhere. Preserve the branch within each project.
        const branch = rootsByCategory
          ? { roots: rootsByCategory.get(group.id) ?? [], children: forest.children }
          : buildForest(group.items, props.chronological);
        return <details key={group.id} open data-board-group={group.id}
          className="group rounded-md lg:bg-white lg:ring-1 lg:ring-inset lg:ring-slate-200 dark:lg:bg-slate-900 dark:lg:ring-slate-800">
          <GroupSummary id={group.id} title={group.title} count={branch.roots.length}
            category={category ? props : undefined} draggedId={state.rowProps.draggedId} />
          <div className="pb-2 max-lg:space-y-2">
            {!branch.roots.length && <p className="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">No tasks.</p>}
            <TaskTree forest={branch} state={state} />
          </div>
        </details>;
      })}
    </div>
  );
}
