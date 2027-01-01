'use client';

import { useCopyFeedback } from '@/components/use-copy-feedback';
import { touchTarget } from '@cdk/touch-card';
import { Check, Copy } from 'lucide-react';

export function CopyTaskId({ id, compact = false }: { id: string; compact?: boolean }) {
  const { copied, failed, copy, reset } = useCopyFeedback(2000);
  // A handoff is a single opaque identifier. Never copy a prompt or command.
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null;
  if (failed) return (
    <input aria-label="Task ID" value={id} readOnly autoFocus onFocus={e => e.currentTarget.select()}
      onClick={e => e.stopPropagation()} onBlur={reset}
      className={touchTarget + ' w-32 max-w-full rounded border p-1 font-mono text-xs dark:bg-slate-900'} />
  );
  return (
    <button type="button" title="Copy task ID" aria-label={copied ? 'Task ID copied' : 'Copy task ID'}
      className={touchTarget + ' inline-flex shrink-0 items-center gap-1 rounded-md text-xs hover:bg-slate-100 dark:hover:bg-slate-800 ' +
        (compact ? 'p-1' : 'border px-3 py-1.5')}
      onClick={e => { e.stopPropagation(); void copy(id); }}>
      {copied ? <Check size={15} /> : <Copy size={15} />}
      {!compact && (copied ? 'Task ID copied' : 'Copy task ID')}
    </button>
  );
}
