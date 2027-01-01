'use client';

import { createContext, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { sortControls } from '@cdk/sort';
import { useColumnWidths } from '@cdk/table';
import { TASK_SORT_KEYS, TASK_SORT_LABELS, type SortDir, type TaskSortKey } from '@/lib/task-types';

export function boardSorting(value: TaskSortKey, order: SortDir, change: (key: TaskSortKey, dir: SortDir) => void) {
  const controls = sortControls<TaskSortKey>({
    labels: TASK_SORT_LABELS, value, order, change, headerClassName: 'min-h-8 max-w-full uppercase tracking-tight',
    // Keep the direction across fields, except when entering First activity
    // (oldest first) or returning from it to Last updated (newest first).
    ascending: order === 'desc' ? ['started'] : TASK_SORT_KEYS.filter(key => value !== 'started' || key !== 'updated'),
  });
  return { ...controls, order, setOrder: (dir: SortDir) => change(value, dir) };
}

const columns = [
  { key: 'Task', sort: 'name', min: 200, initial: 320 },
  { key: 'Project', sort: 'project', min: 104, initial: 160 },
  { key: 'Due', min: 80, initial: 116 },
  { key: 'Urgent', sort: 'priority', min: 60, initial: 64 },
  { key: 'Progress', sort: 'progress', min: 76, initial: 80 },
  { key: 'Sessions', min: 72, initial: 76 },
  { key: 'Updated', sort: 'updated', min: 80, initial: 96 },
] as const;

const ColumnLayout = createContext<ReturnType<typeof useColumnWidths> | null>(null);
export const boardGrid = 'grid items-center lg:grid-cols-[var(--board-columns)] lg:gap-3 lg:px-3';
// Horizontal padding and the six gaps in boardGrid.
const spacing = 24 + (columns.length - 1) * 12;

/** Share one set of tracks across both tables without re-rendering every task on drag. */
export function BoardColumns({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const layout = useColumnWidths(storageKey, columns, spacing);
  const style = {
    '--board-columns': layout.widths.map(width => `${width}px`).join(' '),
    '--board-width': `${layout.total}px`,
  } as CSSProperties;
  return <ColumnLayout.Provider value={layout}>
    <div ref={layout.container} style={style}>{children}</div>
  </ColumnLayout.Provider>;
}

export function BoardTable({ children, sorting }: { children: ReactNode; sorting: ReturnType<typeof boardSorting> }) {
  const { handle } = useContext(ColumnLayout)!;
  return <div className="overflow-x-auto">
    <div className="lg:min-w-[var(--board-width)]">
      <div className={`${boardGrid} mb-1 select-none border-b border-slate-200 text-xs font-semibold uppercase text-slate-500 max-lg:hidden dark:border-slate-800 dark:text-slate-400`}>
        {columns.map((track, index) => {
          const started = sorting.value === 'started' && track.key === 'Updated';
          const label = started ? 'Started' : track.key;
          const column = 'sort' in track ? sorting.column(started ? 'started' : track.sort, label) : undefined;
          return <div key={track.key} className="relative flex min-h-8 items-center">
            {column?.header ?? label}
            {column?.sort && <span className="sr-only">Sorted {column.sort}</span>}
            {handle(index, label, '-right-3')}
          </div>;
        })}
      </div>
      {children}
    </div>
  </div>;
}

/** Keep inline editors anchored to their cell outside the table's scroll clip. */
export function CellMenu({ children, className }: { children: ReactNode; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const cell = menu.parentElement!;
    function position() {
      const rect = cell.getBoundingClientRect();
      const left = Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8);
      const below = rect.bottom + 4;
      const above = rect.top - menu.offsetHeight - 4;
      const top = below + menu.offsetHeight > window.innerHeight && above >= 8 ? above : below;
      menu.style.left = `${Math.max(8, left)}px`;
      menu.style.top = `${Math.min(top, window.innerHeight - menu.offsetHeight - 8)}px`;
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, []);

  return (
    <div ref={ref} className={`fixed z-30 max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-md border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900
      max-lg:[overflow-wrap:anywhere] max-lg:[&_:is(button,input,select)]:min-h-11 max-lg:[&_button]:min-w-11 max-lg:[&_input]:text-base ${className}`} onClick={event => event.stopPropagation()}>
      {children}
    </div>
  );
}
