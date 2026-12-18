'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const columns = [
  { label: 'Task', min: 200, initial: 320 },
  { label: 'Project', min: 104, initial: 160 },
  { label: 'Due', min: 80, initial: 116 },
  { label: 'Urgent', min: 60, initial: 64 },
  { label: 'Progress', min: 76, initial: 80 },
  { label: 'Sessions', min: 72, initial: 76 },
  { label: 'Updated', min: 80, initial: 96 },
] as const;

type Column = typeof columns[number];
type Widths = Partial<Record<Column['label'], number>>;
const maxWidth = 1600;
const ColumnLayout = createContext<{
  widths: number[];
  resize: (column: Column, width?: number) => void;
} | null>(null);

export const boardGrid = 'grid grid-cols-[var(--board-columns)] items-center gap-3 px-3';
// Horizontal padding and the six gaps in boardGrid.
const spacing = 24 + (columns.length - 1) * 12;
const defaultMetadataWidth = columns.slice(1).reduce((sum, column) => sum + column.initial, 0);

function readWidths(key: string): Widths {
  const widths: Widths = {};
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const { label, min } of columns) {
      const value = saved?.[label];
      if (Number.isInteger(value) && value >= min && value <= maxWidth) widths[label] = value;
    }
  } catch { /* Use defaults when browser storage is unavailable or invalid. */ }
  return widths;
}

/** Share one set of tracks across both tables without re-rendering every task on drag. */
export function BoardColumns({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [custom, setCustom] = useState(() => readWidths(storageKey));

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(Math.floor(entry.contentRect.width)));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(custom)); }
    catch { /* Resizing still works without persistence. */ }
  }, [custom, storageKey]);

  function resize(column: Column, width?: number) {
    setCustom(previous => ({ ...previous, [column.label]: width === undefined ? undefined
      : Math.max(column.min, Math.min(maxWidth, Math.round(width))) }));
  }

  // The automatic task width follows the pane, not drags on other columns.
  const widths = columns.map(({ label, min, initial }) => custom[label] ?? (label === 'Task'
    ? Math.max(min, available - spacing - defaultMetadataWidth) : initial));
  const style = {
    '--board-columns': widths.map(width => `${width}px`).join(' '),
    '--board-width': `${widths.reduce((sum, width) => sum + width, spacing)}px`,
  } as CSSProperties;

  return (
    <ColumnLayout.Provider value={{ widths, resize }}>
      <div ref={container} style={style}>{children}</div>
    </ColumnLayout.Provider>
  );
}

export function BoardTable({ children, chronological }: { children: ReactNode; chronological?: boolean }) {
  const { widths, resize } = useContext(ColumnLayout)!;
  const drag = useRef<{ x: number; width: number } | null>(null);

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[var(--board-width)]">
        <div className={`${boardGrid} mb-1 select-none border-b border-slate-200 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400`}>
          {columns.map((column, index) => (
            <div key={column.label} className="relative py-2">
              {chronological && column.label === 'Updated' ? 'Started' : column.label}
              <span
                role="separator"
                aria-label={`Resize ${chronological && column.label === 'Updated' ? 'Started' : column.label} column`}
                aria-orientation="vertical"
                aria-valuemin={column.min}
                aria-valuemax={maxWidth}
                aria-valuenow={widths[index]}
                aria-valuetext={`${widths[index]} pixels`}
                tabIndex={0}
                title={`Resize ${chronological && column.label === 'Updated' ? 'Started' : column.label} (${widths[index]} px). Double-click to reset.`}
                className="absolute inset-y-0 -right-3 flex w-3 touch-none cursor-col-resize items-center justify-center text-slate-300 after:h-4 after:w-px after:bg-current hover:text-sky-500 focus-visible:text-sky-500 active:text-sky-500 dark:text-slate-600 dark:hover:text-sky-400 dark:focus-visible:text-sky-400"
                onPointerDown={event => {
                  if (!event.isPrimary || event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = { x: event.clientX, width: widths[index] };
                }}
                onPointerMove={event => {
                  if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
                    resize(column, drag.current.width + event.clientX - drag.current.x);
                  }
                }}
                onLostPointerCapture={() => { drag.current = null; }}
                onDoubleClick={() => resize(column)}
                onKeyDown={event => {
                  if (event.key === 'ArrowLeft') resize(column, widths[index] - 8);
                  else if (event.key === 'ArrowRight') resize(column, widths[index] + 8);
                  else if (event.key === 'Home') resize(column);
                  else return;
                  event.preventDefault();
                }}
              />
            </div>
          ))}
        </div>
        {children}
      </div>
    </div>
  );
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
