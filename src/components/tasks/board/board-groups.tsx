'use client';

import type { ReactNode } from 'react';
import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Folder, GitBranch, Inbox, Pencil, Settings } from 'lucide-react';
import type { TaskCategory, TaskItem } from '@/lib/task-types';
import { activityGroups } from '@/lib/activity-groups';
import { useLights } from '@/components/presence';
import { buildForest, visibleSessionCount, type Forest } from './forest';
import { TaskRow } from './task-row';
import type { RowContext, ViewMode } from './types';

/** Sentinel for the "Unassigned" pseudo-category (which has no topic id). */
export const UNASSIGNED_GROUP_KEY = '__unassigned__';

export function TaskBranch(props: {
  item: TaskItem;
  depth: number;
  collapsedMap: Record<string, boolean>;
  selectedId: string | null;
  children: Map<string, TaskItem[]>;
  ctx: RowContext;
}) {
  const { item, depth, collapsedMap, selectedId, children, ctx } = props;
  const isCollapsed = collapsedMap[item.id] ?? true;
  return (
    <>
      <TaskRow
        task={item}
        depth={depth}
        hasChildren={children.has(item.id)}
        collapsed={isCollapsed}
        sessionCount={visibleSessionCount(item, children, isCollapsed)}
        selected={selectedId === item.id}
        {...ctx}
      />
      {!isCollapsed &&
        (children.get(item.id) ?? []).map((child) => (
          <TaskBranch key={child.id} item={child} depth={depth + 1} collapsedMap={collapsedMap} selectedId={selectedId} children={children} ctx={ctx} />
        ))}
    </>
  );
}

function GroupSummary(props: {
  title: string;
  icon: ReactNode;
  count: number;
  draggedId: string | null;
  selected: boolean;
  onSelect?: () => void;
  projectId?: string;
  onRename?: (title: string) => void;
  categoryId?: string | null;
  onDropCategory?: (draggedId: string, categoryId: string | null) => void;
}) {
  const [over, setOver] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const droppable = Boolean(props.onDropCategory) && props.categoryId !== undefined && Boolean(props.draggedId);

  function commit() {
    setEditing(false);
    const next = draft.trim();
    if (next && next !== props.title) props.onRename?.(next);
  }

  return (
    <summary
      className={`flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 ${props.selected || over ? 'ring-2 ring-inset ring-sky-400' : ''}`}
      onClick={props.onSelect}
      onDragOver={(e) => {
        if (!props.draggedId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!props.draggedId || !props.onDropCategory) return;
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData('text/plain') || props.draggedId;
        props.onDropCategory(id, props.categoryId ?? null);
      }}
    >
      <ChevronRight size={14} className="shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
      {props.icon}
      {props.onRename ? (
        editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              else if (e.key === 'Escape') setEditing(false);
            }}
            className="min-w-0 flex-1 rounded-md border border-sky-400 bg-white px-2 py-0.5 text-sm font-semibold outline-none dark:bg-slate-950"
            aria-label="Category name"
          />
        ) : (
          <button
            className="group/rename inline-flex min-w-0 flex-1 items-center gap-1"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setDraft(props.title);
              setEditing(true);
            }}
            type="button"
          >
            <span className="min-w-0 truncate text-sm font-semibold text-slate-900 hover:underline dark:text-slate-100">{props.title}</span>
            <Pencil size={12} className="shrink-0 text-slate-400 opacity-0 transition-opacity group-hover/rename:opacity-100" />
          </button>
        )
      ) : (
        <span className="min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{props.title}</span>
      )}
      <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
        {props.count} task{props.count === 1 ? '' : 's'}
      </span>
      {droppable && over && <span className="shrink-0 text-xs text-sky-500">Drop to move</span>}
      {props.projectId && <Link
        href={'/projects/' + encodeURIComponent(props.projectId) + '#definition'}
        prefetch={false}
        aria-label={'Project settings for ' + props.title}
        title={'Project settings for ' + props.title}
        className="sticky right-2 -my-2 ml-auto inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-white text-slate-600 hover:bg-sky-100 hover:text-sky-900 focus-visible:ring-2 focus-visible:ring-sky-500 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-sky-900 dark:hover:text-sky-100"
        onClick={event => event.stopPropagation()}>
        <Settings size={17} aria-hidden />
      </Link>}
    </summary>
  );
}

function Group(props: {
  title: string;
  icon: ReactNode;
  groupKey: string;
  roots: TaskItem[];
  count: number;
  children: Map<string, TaskItem[]>;
  collapsedMap: Record<string, boolean>;
  selectedId: string | null;
  selectedKey: string | null;
  ctx: RowContext;
  categoryId?: string | null;
  projectId?: string;
  onSelectCategory: (categoryId: string | null) => void;
  onRename?: (title: string) => void;
  onDropCategory?: (draggedId: string, categoryId: string | null) => void;
}) {
  const { roots, children, collapsedMap, selectedId, ctx } = props;
  return (
    <details open className="group rounded-md bg-white ring-1 ring-inset ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
      <GroupSummary
        title={props.title}
        icon={props.icon}
        count={props.count}
        draggedId={ctx.draggedId}
        selected={props.selectedKey === props.groupKey}
        onSelect={props.categoryId === undefined ? undefined : () => props.onSelectCategory(props.categoryId ?? null)}
        projectId={props.projectId}
        onRename={props.onRename}
        categoryId={props.categoryId}
        onDropCategory={props.onDropCategory}
      />
      <div className="pb-2">
        {roots.length === 0 && <p className="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">No tasks.</p>}
        {roots.map((root) => (
          <TaskBranch key={root.id} item={root} depth={0} collapsedMap={collapsedMap} selectedId={selectedId} children={children} ctx={ctx} />
        ))}
      </div>
    </details>
  );
}

/** Grouped (category or project) rendering of the given tasks. */
export function BoardGroups(props: {
  view: Exclude<ViewMode, 'list'>;
  chronological?: boolean;
  forest: Forest;
  categories: TaskCategory[];
  allTasks: TaskItem[];
  collapsedMap: Record<string, boolean>;
  selectedId: string | null;
  selectedKey: string | null;
  ctx: RowContext;
  onSelectCategory: (categoryId: string | null) => void;
  onRenameCategory: (categoryId: string, title: string) => void;
  onDropCategory: (draggedId: string, categoryId: string | null) => void;
}) {
  const { forest } = props;

  const lights = useLights();
  const category = props.view === 'category';
  const definitions = category
    ? [...props.categories, { id: UNASSIGNED_GROUP_KEY, title: 'Unassigned' }]
    : props.ctx.projects.map(p => ({ id: p.id, title: p.display_name }));
  const groups = activityGroups(definitions, props.allTasks,
    task => category ? [task.topic_id ?? UNASSIGNED_GROUP_KEY] : task.project_ids,
    task => Math.max(task.last_activity_at ? Date.parse(task.last_activity_at) : -Infinity, lights.taskSeenAt[task.id] ?? -Infinity));
  if (!category && !groups.some(group => group.items.length)) {
    return <p className="px-3 py-2 text-sm text-slate-500 dark:text-slate-400">
      No tasks in this section have a project.
    </p>;
  }
  return (
    <div className="space-y-3">
      {groups.filter(group => category || group.items.length).map(group => {
        const unassigned = category && group.id === UNASSIGNED_GROUP_KEY;
        // A child with its own project must remain visible when the parent is
        // unassigned or belongs elsewhere. Preserve the branch within each project.
        const {roots,children} = category
          ? {roots:forest.roots.filter(task => (task.topic_id ?? UNASSIGNED_GROUP_KEY) === group.id), children:forest.children}
          : buildForest(group.items, props.chronological);
        const Icon = unassigned ? Inbox : category ? Folder : GitBranch;
        return <Group key={group.id} groupKey={group.id} title={group.title} icon={<Icon size={14} className="shrink-0 text-slate-400" />}
          roots={roots} count={roots.length} children={children} collapsedMap={props.collapsedMap}
          selectedId={props.selectedId} selectedKey={props.selectedKey} ctx={props.ctx} onSelectCategory={props.onSelectCategory}
          categoryId={category ? (unassigned ? null : group.id) : undefined}
          projectId={category ? undefined : group.id}
          onRename={category && !unassigned ? title => props.onRenameCategory(group.id, title) : undefined}
          onDropCategory={category ? props.onDropCategory : undefined} />;
      })}
    </div>
  );
}
