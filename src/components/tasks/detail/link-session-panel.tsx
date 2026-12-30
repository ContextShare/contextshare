'use client';

import { useState, type FormEvent } from 'react';
import { Link2 } from 'lucide-react';
import { taskControl, taskSubmit } from '../styles';

/** Associate an existing session with this task by session id. */
export function LinkSessionPanel({ onLink, busy }: {
  onLink: (sessionId: string) => Promise<boolean>;
  busy: boolean;
}) {
  const [value, setValue] = useState('');

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const id = value.trim();
    if (!id) return;
    const ok = await onLink(id);
    if (ok) setValue('');
  }

  return (
    <form onSubmit={submit} className="flex items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-xs text-slate-500 dark:text-slate-400">Session id</span>
        <input
          className={taskControl + ' font-mono'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="e.g. sess_…"
        />
      </label>
      <button type="submit" disabled={busy} className={taskSubmit}>
        <Link2 size={14} /> Link
      </button>
    </form>
  );
}
