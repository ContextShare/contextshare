'use client';

import { InlineRename } from '@/components/inline-rename';
import { useLights, PresenceLight } from '@/components/presence';
import { TouchDetail, touchCard, touchHeading, touchTarget } from '@cdk/touch-card';
import { useRef, useState } from 'react';
import type { DragEvent, MouseEvent } from 'react';
import { CalendarDays, CheckCircle2, ChevronRight, Circle, Clock, MessageSquare, Pencil } from 'lucide-react';
import { progressLabel } from '@/lib/task-types';
import { LiveTime } from '@/components/live-time';
import { CopyTaskId } from '../copy-task-id';
import { dueAtFromInput, dueDateInput } from '../due-date';
import { boardGrid, CellMenu } from './board-columns';
import { ProjectTagInput } from './project-tag-input';
import type { DropZone, TaskRowProps } from './types';

function zoneFor(e: DragEvent<HTMLElement>): DropZone {
  const rect = e.currentTarget.getBoundingClientRect();
  const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
  if (ratio < 0.25) return 'before';
  if (ratio > 0.75) return 'after';
  return 'child';
}

function stop(e: MouseEvent) {
  e.stopPropagation();
}

/** One task row with inline edit controls, selection highlight and native drag & drop. */
export function TaskRow(props: TaskRowProps) {
  const lights = useLights();
  const { task, depth, hasChildren, collapsed, sessionCount, selected, projects, draggedId } = props;
  const [editing, setEditing] = useState<'title' | 'due' | null>(null);
  const [editingPriority, setEditingPriority] = useState(false);
  const priorityTrigger = useRef<HTMLButtonElement>(null);
  const [dueDraft, setDueDraft] = useState('');
  const [overZone, setOverZone] = useState<DropZone | null>(null);

  const highlight =
    overZone === 'child'
      ? 'ring-2 ring-inset ring-sky-400'
      : overZone === 'before'
        ? 'shadow-[inset_0_2px_0_0_#38bdf8]'
        : overZone === 'after'
          ? 'shadow-[inset_0_-2px_0_0_#38bdf8]'
          : '';

  const titleClass = task.completed
    ? 'text-slate-400 line-through dark:text-slate-500'
    : 'text-slate-900 dark:text-slate-100';
  const progress = progressLabel(task);
  const sessions = `${sessionCount} session${sessionCount === 1 ? '' : 's'}`;
  const turns = `${task.current_turns} turn${task.current_turns === 1 ? '' : 's'}`;
  const nested = depth === 0 ? '' : depth === 1 ? 'max-lg:ml-2' : 'max-lg:ml-4';
  const priorityLabel = task.priority === null ? 'Set priority' : `Priority ${task.priority}`;

  function closePriority() {
    setEditingPriority(false);
    priorityTrigger.current?.focus();
  }

  return (
    <div
      data-board-task={task.id}
      data-presence={lights.tasks[task.id]}
      draggable={!editing}
      onClick={() => props.onOpen(task)}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
        props.onDragStart(task);
      }}
      onDragEnd={props.onDragEnd}
      onDragOver={(e) => {
        if (!draggedId || draggedId === task.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOverZone(zoneFor(e));
      }}
      onDragLeave={() => setOverZone(null)}
      onDrop={(e) => {
        e.preventDefault();
        setOverZone(null);
        const id = e.dataTransfer.getData('text/plain') || draggedId;
        if (!id || id === task.id) return;
        props.onDropOnTask(id, task, zoneFor(e));
      }}
      className={`${boardGrid} ${touchCard} ${nested} group cursor-pointer max-lg:grid-cols-[minmax(0,1fr)_auto] lg:rounded-md lg:py-2 lg:hover:bg-slate-50 dark:lg:hover:bg-slate-800/40 ${selected ? 'outline outline-1 -outline-offset-1 outline-sky-300 bg-sky-50 dark:outline-sky-800 dark:bg-sky-950/40' : ''} ${highlight}`}
    >
      {/* On a phone the title spans the card and its tools sit beside the project. */}
      <div className="min-w-0 items-center gap-1 max-lg:contents lg:flex" style={{ paddingLeft: `min(${depth * 20}px, 40%)` }}>
        <div className="col-span-full flex min-w-0 flex-1 items-center lg:gap-2">
          <button
            className={touchTarget + ' inline-flex shrink-0 items-center justify-center rounded-full text-slate-400 hover:text-emerald-500 max-lg:-ml-2 max-lg:text-slate-500 max-lg:dark:text-slate-400'}
            onClick={(e) => {
              stop(e);
              props.onToggleCompleted(task);
            }}
            aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
            type="button"
          >
            {task.completed ? <CheckCircle2 size={18} className="text-emerald-500" /> : <Circle size={18} />}
          </button>

          {hasChildren && (
            <button
              className={touchTarget + ' inline-flex shrink-0 items-center justify-center rounded p-0.5 text-slate-400 hover:text-slate-600 max-lg:order-last max-lg:-mr-2 max-lg:text-slate-600 max-lg:dark:text-slate-300 dark:hover:text-slate-300'}
              onClick={(e) => {
                stop(e);
                props.onToggleCollapsed(task);
              }}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand subtasks' : 'Collapse subtasks'}
              type="button"
            >
              <ChevronRight size={14} className={`transition-transform ${collapsed ? '' : 'rotate-90'}`} />
            </button>
          )}

          {editing === 'title' ? (
            <InlineRename
              label="Task title" value={task.title}
              save={(title) => props.onRename(task, title)} close={() => setEditing(null)}
              className="flex-1 border-sky-400 px-2 py-0.5 text-sm max-lg:min-h-11 max-lg:text-base dark:bg-slate-950"
            />
          ) : (
            <button onClick={(e) => { stop(e); props.onOpen(task); }} className={`${touchHeading} min-w-0 flex-1 text-left text-sm font-medium hover:underline max-lg:min-h-11 lg:truncate ${titleClass}`} type="button">
              <PresenceLight task state={lights.tasks[task.id]} />{task.title}
            </button>
          )}
        </div>
        {editing !== 'title' && (
          <div className="flex min-w-0 items-center max-lg:col-start-2 max-lg:row-start-2 max-lg:[&>button]:size-11 max-lg:[&>button]:justify-center max-lg:[&>input]:min-h-11 max-lg:[&>input]:w-20 max-lg:[&_svg]:size-4 lg:gap-1">
            <CopyTaskId id={task.id} compact />
            <button
              className="inline-flex shrink-0 items-center rounded p-0.5 text-slate-400 lg:[@media(hover:hover)]:opacity-0 focus-visible:opacity-100 hover:text-slate-600 group-hover:opacity-100 max-lg:text-slate-600 max-lg:dark:text-slate-300 dark:hover:text-slate-300"
              onClick={(e) => {
                stop(e);
                setEditing('title');
              }}
              aria-label="Rename task"
              type="button"
            >
              <Pencil size={12} />
            </button>
          </div>
        )}
      </div>

      <div className="relative min-w-0 max-lg:col-start-1 max-lg:row-start-2" onClick={stop}>
        <ProjectTagInput
          task={task}
          projects={projects}
          onSave={(ids, prim) => props.onSetProjects(task, ids, prim)}
          onCreate={props.onCreateProject}
        />
      </div>

      <div className="col-span-full flex min-w-0 flex-wrap items-center justify-between gap-x-1 lg:contents">
        {editing === 'due' ? (
          <input
            autoFocus
            type="date"
            value={dueDraft}
            onChange={(e) => {
              setEditing(null);
              const due = dueAtFromInput(e.target.value, task.due_at);
              if (due !== task.due_at) props.onSetDue(task, due);
            }}
            onBlur={() => setEditing(null)}
            onClick={stop}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(null);
            }}
            className="min-w-0 rounded-md border border-sky-400 bg-white px-1 py-0.5 text-xs outline-none max-lg:min-h-11 max-lg:max-w-full max-lg:text-base dark:bg-slate-950"
            aria-label="Due date"
          />
        ) : (
          <button
            className={`${touchTarget} inline-flex min-w-0 items-center gap-1 rounded-md border border-transparent px-1 py-1 text-xs hover:border-slate-200 dark:hover:border-slate-700 ${task.due_at ? 'text-slate-700 dark:text-slate-200' : 'text-slate-500 lg:text-slate-400 dark:text-slate-400 dark:lg:text-slate-500'}`}
            onClick={(e) => {
              stop(e);
              setDueDraft(dueDateInput(task.due_at));
              setEditing('due');
            }}
            type="button"
          >
            <CalendarDays size={12} /> <span className="truncate">{task.due_at ? dueDateInput(task.due_at) : 'Due'}</span>
          </button>
        )}

        <div className="relative shrink-0" onClick={stop}
          onBlur={event => {
            if (editingPriority && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setEditingPriority(false);
          }}
          onKeyDown={event => {
            if (!editingPriority || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            closePriority();
          }}>
          <button
            ref={priorityTrigger}
            className={`${touchTarget} inline-flex w-full items-center justify-center rounded px-1.5 py-0.5 text-xs ${task.priority === 0 ? 'bg-rose-100 font-semibold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 ' + (task.priority === null ? 'lg:text-slate-300 dark:lg:text-slate-600' : 'lg:text-slate-400 dark:lg:text-slate-500')}`}
            onClick={(e) => { stop(e); setEditingPriority((v) => !v); }}
            title={priorityLabel}
            aria-label={priorityLabel}
            aria-expanded={editingPriority}
            type="button"
          >
            {task.priority === null ? <><span className="lg:hidden">Priority</span><span className="hidden lg:inline">—</span></> : `P${task.priority}`}
          </button>
          {editingPriority && (
            <>
              <button className="fixed inset-0 z-10 cursor-default" onClick={closePriority} aria-label="Close priority picker" tabIndex={-1} type="button" />
              <CellMenu className="w-28 p-1">
                {[null, 0, 1, 2, 3].map((p) => (
                  <button
                    key={String(p)}
                    className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800 ${task.priority === p ? 'font-semibold text-sky-700 dark:text-sky-300' : 'text-slate-700 dark:text-slate-200'}`}
                    aria-pressed={task.priority === p}
                    onClick={() => { closePriority(); props.onSetPriority(task, p); }}
                    type="button"
                  >
                    <span>{p === null ? 'Empty' : `P${p}`}</span>
                    {p === 0 && <span className="text-[10px] text-rose-500">urgent</span>}
                  </button>
                ))}
              </CellMenu>
            </>
          )}
        </div>

        <span className="hidden truncate text-xs text-slate-500 lg:block dark:text-slate-400" title="Progress (current turns / expected turns)">
          {progress || '—'}
        </span>

        <span
          className="hidden items-center justify-center gap-1 text-xs text-slate-400 lg:inline-flex dark:text-slate-500"
          title={`${sessionCount} bound session${sessionCount === 1 ? '' : 's'}${hasChildren && collapsed ? ' including subtasks' : ''}`}
        >
          <MessageSquare size={12} />
          {sessionCount}
        </span>

        <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400" title={task.first_activity_at ? 'First activity in this branch' : 'Last updated (session activity)'}>
          <Clock size={12} />
          <LiveTime value={task.first_activity_at ?? task.last_activity_at ?? task.updated_at} />
        </span>
      </div>
      <div className="col-span-full min-w-0 border-t border-slate-200 lg:hidden dark:border-slate-700" onClick={stop}>
        <TouchDetail label={sessions} value={progress ? progress + ' of target' : turns}>
          <p>{hasChildren && collapsed
            ? `${task.session_count} directly linked and ${sessionCount - task.session_count} in subtasks.`
            : 'Only sessions linked directly to this task are counted.'}</p>
          <p>{turns} across this task and its subtasks{task.expected_turns == null ? '.' : ` against a target of ${task.expected_turns}.`}</p>
        </TouchDetail>
      </div>
    </div>
  );
}
