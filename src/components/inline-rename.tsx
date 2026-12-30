'use client';

import { useRef, useState, type ReactNode } from 'react';

type RenameProps = {
  label: string;
  value: string;
  save: (next: string) => void;
  className: string;
};

/** A title button that can also sit inside a collapsible section's summary. */
export function RenameButton({ buttonClassName, children, ...input }: RenameProps & {
  buttonClassName: string;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) return <InlineRename {...input} close={() => setEditing(false)} />;
  return <button type="button" className={buttonClassName} onClick={event => {
    event.preventDefault();
    event.stopPropagation();
    setEditing(true);
  }}>{children}</button>;
}

/** Commit on blur, including the mobile Done key. Escape cancels just this edit. */
export function InlineRename({ label, value, save, close, className }: RenameProps & { close: () => void }) {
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
