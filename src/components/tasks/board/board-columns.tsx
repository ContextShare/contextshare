'use client';

import { createContext, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useColumnWidths } from '@cdk/table';

const columns = [
  { key: 'Task', min: 200, initial: 320 },
  { key: 'Project', min: 104, initial: 160 },
  { key: 'Due', min: 80, initial: 116 },
  { key: 'Urgent', min: 60, initial: 64 },
  { key: 'Progress', min: 76, initial: 80 },
  { key: 'Sessions', min: 72, initial: 76 },
  { key: 'Updated', min: 80, initial: 96 },
] as const;

const ColumnLayout = createContext<ReturnType<typeof useColumnWidths> | null>(null);
export const boardGrid = 'grid grid-cols-[var(--board-columns)] items-center gap-3 px-3';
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

export function BoardTable({ children, chronological }: { children: ReactNode; chronological?: boolean }) {
  const { handle } = useContext(ColumnLayout)!;
  return <div className="overflow-x-auto">
    <div className="min-w-[var(--board-width)]">
      <div className={`${boardGrid} mb-1 select-none border-b border-slate-200 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400`}>
        {columns.map(({ key }, index) => {
          const label = chronological && key === 'Updated' ? 'Started' : key;
          return <div key={key} className="relative py-2">{label}{handle(index, label, '-right-3')}</div>;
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
    <div ref={ref} className={`fixed z-30 max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-md border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900 ${className}`} onClick={event => event.stopPropagation()}>
      {children}
    </div>
  );
}
