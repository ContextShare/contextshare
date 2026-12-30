'use client';

import Link from 'next/link';
import { ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLights } from '@/components/presence';
import { TaskDetailView } from './task-detail-view';
import type { TaskCreation } from '../create-task-modal';

const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;
const WIDTH_STORAGE_KEY = 'pcp_projects_detail_w';

/** Resizable task detail pane used beside the projects board. */
export function TaskDetailDrawer({ id, creation, onClose, onDeleted }: { id: string; creation: TaskCreation; onClose: () => void; onDeleted?: () => void }) {
  const presence = useLights().tasks[id];
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const widthRef = useRef(DEFAULT_WIDTH);

  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY));
      if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
        widthRef.current = saved;
        setWidth(saved);
      }
    } catch {
      // Width persistence is advisory and can be unavailable in private browsing.
    }

    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('keydown', escape);
    };
  }, [onClose]);

  function setPanelWidth(next: number) {
    const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next));
    widthRef.current = clamped;
    setWidth(clamped);
  }

  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = widthRef.current;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    function onMove(moveEvent: PointerEvent) {
      // The divider is on the pane's left edge, so moving it left grows the pane.
      setPanelWidth(startWidth + startX - moveEvent.clientX);
    }

    function onUp() {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(widthRef.current));
      } catch {
        // Width persistence is advisory and can be unavailable in private browsing.
      }
    }

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp, { once: true });
  }

  function adjustWidth(delta: number) {
    setPanelWidth(widthRef.current + delta);
    try {
      window.localStorage.setItem(WIDTH_STORAGE_KEY, String(widthRef.current));
    } catch {
      // Width persistence is advisory and can be unavailable in private browsing.
    }
  }

  return (
    <aside
      aria-label="Task detail panel"
      data-presence={presence}
      className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-[min(100vw,720px)] flex-col border-l border-slate-200 shadow-2xl lg:sticky lg:top-0 lg:z-10 lg:h-[calc(100vh-57px)] lg:w-[var(--pcp-detail-w)] lg:max-w-none lg:shrink-0 lg:shadow-none dark:border-slate-800 ${presence ? '' : 'bg-slate-50 dark:bg-slate-950'}`}
      role="complementary"
      style={{ ['--pcp-detail-w' as string]: `${width}px` } as React.CSSProperties}
    >
      <div
        aria-label="Resize task detail panel"
        aria-orientation="vertical"
        aria-valuemax={MAX_WIDTH}
        aria-valuemin={MIN_WIDTH}
        aria-valuenow={width}
        className="group absolute inset-y-0 left-0 z-10 hidden w-2 -translate-x-1/2 cursor-col-resize items-center justify-center lg:flex"
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') { event.preventDefault(); adjustWidth(16); }
          if (event.key === 'ArrowRight') { event.preventDefault(); adjustWidth(-16); }
        }}
        onPointerDown={startResize}
        role="separator"
        tabIndex={0}
        title="Drag to resize"
      >
        <span className="h-16 w-1 rounded-full bg-slate-300 transition-colors group-hover:bg-sky-500 group-focus:bg-sky-500 dark:bg-slate-700 dark:group-hover:bg-sky-400 dark:group-focus:bg-sky-400" />
      </div>
      <header className={`flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800 ${presence ? 'bg-transparent' : 'bg-white dark:bg-slate-900'}`}>
        <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">Task details</span>
        <div className="flex items-center gap-2">
          <Link
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            href={`/tasks/${encodeURIComponent(id)}`}
          >
            <ExternalLink size={14} /> View task detail
          </Link>
          <button
            aria-label="Close task detail"
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            onClick={onClose}
            type="button"
          >
            <X size={18} />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <TaskDetailView key={id} id={id} creation={creation} hideNavigation onDeleted={onDeleted} />
      </div>
    </aside>
  );
}
