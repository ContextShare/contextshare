'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';

/** A navigation disclosure stays open while focus moves among its links. */
export function useMenu(id: string, onOpen?: () => void) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return {
    root, open, close: () => setOpen(false),
    button: {
      ref: trigger, 'aria-expanded': open, 'aria-controls': open ? id : undefined,
      onClick() { if (!open) onOpen?.(); setOpen(!open); },
    },
    panel: {
      id,
      onClick(event: MouseEvent) { if ((event.target as Element).closest('a')) setOpen(false); },
    },
  };
}
