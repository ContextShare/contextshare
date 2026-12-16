import type { SessionInsight } from '@/lib/stats-overview';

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

export function percent(value: number, max: number) {
  return max > 0 ? `${Math.min(100, Math.max(0, 100 * value / max))}%` : '0%';
}

// Sum only independently measured session values. Per-action durations can
// overlap one another, and token subsets are already part of their parents.
export function reported(rows: SessionInsight[], select: (row: SessionInsight) => number | null) {
  const values = rows.map(select).filter((v): v is number => v != null);
  return {
    total: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
    coverage: `${values.length} of ${rows.length} ${rows.length === 1 ? 'session' : 'sessions'}`,
  };
}
