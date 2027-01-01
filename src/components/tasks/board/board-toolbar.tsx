'use client';

import { ContextHelp } from '@/components/context-help';
import { RenameButton } from '@/components/inline-rename';
import { touchTarget } from '@cdk/touch-card';

import { LayoutGrid, List, ListTodo, Pencil, Plus } from 'lucide-react';
import { taskControl } from '../styles';
import type { SortDir } from '@/lib/task-types';
import type { boardSorting } from './board-columns';
import type { ViewMode } from './types';

const VIEWS: { key: ViewMode; label: string; icon: typeof List }[] = [
  { key: 'list', label: 'List', icon: List },
  { key: 'category', label: 'Category', icon: ListTodo },
  { key: 'project', label: 'Project', icon: LayoutGrid },
];

const BTN = touchTarget + ' inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800';
const BTN_ACTIVE = 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100';

/** Board heading (inline-editable name), create buttons, view switcher and sort controls. */
export function BoardToolbar(props: {
  boardName: string;
  view: ViewMode;
  sorting: ReturnType<typeof boardSorting>;
  onRenameBoard: (name: string) => void;
  onAddCategory: () => void;
  onAddTask: () => void;
  onViewChange: (view: ViewMode) => void;
}) {
  return (
    <div className="mb-5 space-y-2 lg:space-y-4">
      <div className="flex flex-wrap items-center gap-2 lg:gap-3">
        <RenameButton label="Board name" value={props.boardName} save={props.onRenameBoard}
          className="border-sky-400 px-2 py-1 text-2xl font-semibold max-lg:min-h-11 dark:bg-slate-950"
          buttonClassName={touchTarget + ' group inline-flex max-w-full items-center gap-2 text-left text-2xl font-semibold text-slate-950 [overflow-wrap:anywhere] hover:text-sky-600 dark:text-slate-50 dark:hover:text-sky-300'}>
          {props.boardName}
          <Pencil size={16} className="shrink-0 text-slate-400 transition-opacity group-hover:opacity-100 lg:opacity-0" />
        </RenameButton>
        <div className="ml-auto flex flex-wrap items-center gap-2 max-lg:w-full max-lg:[&>button]:grow max-lg:[&>button]:justify-center">
          <button className={BTN} onClick={props.onAddCategory} type="button">
            <Plus size={14} /> Add category
          </button>
          <button
            className={touchTarget + ' inline-flex items-center gap-1.5 rounded-md bg-slate-950 px-3 py-1.5 text-sm font-medium text-white hover:-translate-y-0.5 hover:bg-slate-800 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300'}
            onClick={props.onAddTask}
            aria-haspopup="dialog"
            type="button"
          >
            <Plus size={14} /> Add task
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 lg:gap-3">
        <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 p-1 max-lg:w-full dark:border-slate-700">
          {VIEWS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              className={`${touchTarget} inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-sm max-lg:grow max-lg:px-1 ${props.view === key ? BTN_ACTIVE : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
              aria-pressed={props.view === key}
              onClick={() => props.onViewChange(key)}
              type="button"
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-2 max-lg:w-full max-lg:[&>select]:min-h-11 max-lg:[&>select]:grow max-lg:[&_button]:size-11">
          {props.sorting.select('Sort by', taskControl)}
          <select
            className={taskControl}
            value={props.sorting.order}
            onChange={(e) => props.sorting.setOrder(e.target.value as SortDir)}
            aria-label="Sort direction"
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          {props.sorting.value === 'started' && <ContextHelp label="First activity"
            help="Each branch uses its earliest visible activity, including subtasks. Completed subtasks stay in date order." />}
        </div>
      </div>
    </div>
  );
}
