import { ExternalLink } from 'lucide-react';
import type { ApprovalItem } from '@/lib/approval/contract';
import { labels } from './inbox';

import { control, button, link, quiet } from '@cdk/styles';

export { quiet, link };
export { primary } from '@cdk/styles';
export const input = control + ' w-full py-2';
export const secondary = button + ' bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100';

// Use a plain link so listing questions never preloads transcript content.
export function LatestMessageLink({ id, title }: { id: string; title: string }) {
  return <a href={`/approvals/${encodeURIComponent(id)}/context`} target="_blank" rel="noopener noreferrer"
    title={`Latest message for “${title}” (opens in a new tab)`}
    className={`${link} inline-flex min-h-9 shrink-0 items-center gap-1 rounded-sm text-xs`}>
    Latest message <ExternalLink size={13} aria-hidden="true" />
  </a>;
}

export function Status({ state }: Pick<ApprovalItem, 'state'>) {
  const color = state === 'open' ? 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200'
    : state === 'consumed' ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
    : ['offline', 'local', 'clarification'].includes(state) ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  return <span className={`rounded px-2 py-1 text-xs font-medium ${color}`}>{labels[state]}</span>;
}

export function ModelConfidence({ value }: { value: number | null | undefined }) {
  const valid = typeof value === 'number' && value >= 0 && value <= 1;
  return <span className={`ml-auto text-xs leading-5 tabular-nums ${quiet}`}>
    {valid ? `Model confidence ${Number((value * 100).toFixed(1))}%` : 'Model confidence unmeasured'}
  </span>;
}

export function Uncertainty({ value }: { value: number | null }) {
  return <span className={`inline-flex items-center gap-2 text-xs tabular-nums ${quiet}`}>
    {value == null ? 'Unmeasured' : <>
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" aria-hidden>
        <span className="block h-full rounded-full bg-sky-600 dark:bg-sky-400" style={{ width: `${value * 100}%` }} />
      </span>
      <span>Uncertainty {value.toFixed(2)}</span>
    </>}
  </span>;
}
