'use client';

import { useEffect, useRef, useState, type HTMLAttributes } from 'react';

export const sessionSidebar = {
  key: 'pcp_sidebar_w', label: 'Session sidebar', handle: 'Resize session sidebar',
  min: 220, max: 620, initial: 320, side: 'left',
} as const;
export const taskDetails = {
  key: 'pcp_projects_detail_w', label: 'Task details', handle: 'Resize task detail panel',
  min: 320, max: 720, initial: 480, side: 'right',
} as const;
type Panel = typeof sessionSidebar | typeof taskDetails;

export function readPanelWidth({ key, min, max, initial }: Panel) {
  const saved = Number(localStorage.getItem(key));
  return saved >= min && saved <= max ? saved : initial;
}

/** Track a panel's inner edge. Save once when the pointer is released. */
export function usePanelWidth(panel: Panel) {
  const [width, setWidth] = useState<number>(panel.initial);
  const drag = useRef<{ id: number; start: number; width: number; next: number } | null>(null);
  const direction = panel.side === 'left' ? 1 : -1;

  useEffect(() => {
    try { setWidth(readPanelWidth(panel)); }
    catch { /* Keep the default when storage is unavailable. */ }
  }, [panel]);

  function resize(next: number, persist = true) {
    const clamped = Math.min(panel.max, Math.max(panel.min, next));
    setWidth(clamped);
    if (!persist) return;
    try { localStorage.setItem(panel.key, String(clamped)); }
    catch { /* Resizing still works without storage. */ }
  }

  const handle: HTMLAttributes<HTMLDivElement> = {
    role: 'separator', tabIndex: 0, 'aria-label': panel.handle, 'aria-orientation': 'vertical',
    'aria-valuemin': panel.min, 'aria-valuemax': panel.max, 'aria-valuenow': width,
    'aria-valuetext': `${width} pixels`,
    title: 'Drag or use arrow keys to resize. Double-click or press Home to reset.',
    onKeyDown(event) {
      if (event.key === 'ArrowLeft') resize(width - 16 * direction);
      else if (event.key === 'ArrowRight') resize(width + 16 * direction);
      else if (event.key === 'Home') resize(panel.initial);
      else return;
      event.preventDefault();
    },
    onDoubleClick: () => resize(panel.initial),
    onPointerDown(event) {
      if (event.button !== 0 || !event.isPrimary || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, start: event.clientX, width, next: width };
    },
    onPointerMove(event) {
      const active = drag.current;
      if (!active || active.id !== event.pointerId) return;
      active.next = active.width + direction * (event.clientX - active.start);
      resize(active.next, false);
    },
    onLostPointerCapture(event) {
      if (drag.current?.id !== event.pointerId) return;
      resize(drag.current.next);
      drag.current = null;
    },
  };
  return { width, handle };
}
