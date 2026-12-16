import { ChevronLeft, ChevronRight } from 'lucide-react';

export const subtle = 'text-slate-600 dark:text-slate-400';
export const panel = 'min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900';
export const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:pointer-events-none disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800';
export const primary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:pointer-events-none disabled:opacity-50 dark:bg-sky-600';
export const control = 'min-h-10 min-w-0 rounded-lg border border-slate-300 bg-transparent px-3 text-sm dark:border-slate-600 dark:bg-slate-900';
export const selected = 'bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200';
export const hover = 'hover:bg-slate-50 dark:hover:bg-slate-800';
export const divider = 'border-slate-200 dark:border-slate-700';

export function bytes(n: number) {
  const power = Math.max(0, Math.min(5, Math.floor(Math.log(n || 1)/Math.log(1024))));
  return (n/1024**power).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' ' + ['B','KiB','MiB','GiB','TiB','PiB'][power];
}

export function Pager({page, total, limit, label, change}: {
  page: number; total: number; limit: number; label: string; change: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages === 1) return null;
  return <div className="flex items-center justify-between gap-1 text-xs tabular-nums">
    <button type="button" className={button} aria-label={'Previous ' + label} disabled={page <= 1} onClick={() => change(page-1)}>
      <ChevronLeft size={15} aria-hidden />
    </button>
    <span aria-live="polite">{page} of {pages}</span>
    <button type="button" className={button} aria-label={'Next ' + label} disabled={page >= pages} onClick={() => change(page+1)}>
      <ChevronRight size={15} aria-hidden />
    </button>
  </div>;
}
