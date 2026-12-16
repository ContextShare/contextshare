export const quiet = 'text-slate-600 dark:text-slate-400';
export const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900';
export const link = 'inline-flex min-h-10 items-center gap-1.5 rounded text-sm font-medium text-sky-700 hover:underline dark:text-sky-300';
export const count = (value: number | null) => value == null ? 'Unmeasured' : value.toLocaleString();

export function duration(ms: number | null) {
  if (ms == null) return 'Unmeasured';
  if (ms < 1000) return count(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toLocaleString() + ' s';
  if (ms < 3600000) return Math.floor(ms / 60000) + 'm ' + Math.floor(ms % 60000 / 1000) + 's';
  return count(Math.floor(ms / 3600000)) + 'h ' + Math.floor(ms % 3600000 / 60000) + 'm';
}

export const field = 'min-h-10 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50';
export const control = field + ' inline-flex shrink-0 items-center justify-center gap-1.5 font-medium hover:bg-slate-100 disabled:cursor-default disabled:opacity-50 dark:hover:bg-slate-800';
export const active = 'bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200';
export const coverage = (measured: number, total: number) =>
  count(measured) + ' of ' + count(total) + (total === 1 ? ' session' : ' sessions');
