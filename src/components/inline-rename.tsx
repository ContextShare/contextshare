'use client';

import { useRef } from 'react';

/** Commit on blur, including the mobile Done key. Escape cancels just this edit. */
export function InlineRename({ label, value, save, close, className }: {
  label: string;
  value: string;
  save: (next: string) => void;
  close: () => void;
  className: string;
}) {
  const cancelled = useRef(false);
  return (
    <input
      autoFocus
      aria-label={label}
      defaultValue={value}
      enterKeyHint="done"
      className={`min-w-0 max-w-full rounded-md border bg-white outline-none ${className}`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        cancelled.current = event.key === 'Escape';
        event.currentTarget.blur();
      }}
      onBlur={(event) => {
        const next = event.currentTarget.value.trim();
        close();
        if (!cancelled.current && next && next !== value) save(next);
      }}
    />
  );
}
