'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export function CopyTaskId({ id, compact = false }: { id: string; compact?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  // A handoff is a single opaque identifier. Never copy a prompt or command.
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null;
  if (status === 'manual') return (
    <input aria-label="Task ID" value={id} readOnly autoFocus onFocus={e => e.currentTarget.select()}
      onClick={e => e.stopPropagation()} onBlur={() => setStatus('idle')}
      className="w-32 max-w-full rounded border p-1 font-mono text-xs dark:bg-slate-900" />
  );
  return (
    <button type="button" title="Copy task ID" aria-label={status === 'copied' ? 'Task ID copied' : 'Copy task ID'}
      className={'inline-flex shrink-0 items-center gap-1 rounded-md text-xs hover:bg-slate-100 dark:hover:bg-slate-800 ' +
        (compact ? 'p-1' : 'border px-3 py-1.5')}
      onClick={async e => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(id);
          setStatus('copied');
          window.setTimeout(() => setStatus('idle'), 2000);
        } catch {
          setStatus('manual');
        }
      }}>
      {status === 'copied' ? <Check size={15} /> : <Copy size={15} />}
      {!compact && (status === 'copied' ? 'Task ID copied' : 'Copy task ID')}
    </button>
  );
}
