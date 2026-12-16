import type { TimelineRow } from '@/lib/stats/timeline.mjs';
import { clock, duration, sources, type Entry } from './stats-display';

const names = { input: 'Input', output: 'Output', cached: 'Cached', reasoning: 'Reasoning', total: 'Total' };
export function TokenBreakdown({ usage }: { usage: TimelineRow['usage'] }) {
  return <span className="inline-flex flex-wrap gap-x-3 tabular-nums">
    {(Object.keys(names) as Array<keyof typeof names>).map(key =>
      <span key={key}>{names[key]} <strong>{usage[key]?.toLocaleString() ?? 'Unmeasured'}</strong></span>)}
  </span>;
}

export function StatsDetail({ entry }: { entry: Entry }) {
  const { row, detail } = entry;
  return <section aria-label="Selected operation" aria-live="polite"
    className="mt-2 space-y-1 rounded-lg border border-sky-300 bg-sky-50 p-2 text-xs leading-5 text-slate-800 dark:border-sky-700 dark:bg-sky-950 dark:text-slate-100">
    <strong className="block text-sky-900 dark:text-sky-100">{detail}</strong>
    <p className="flex flex-wrap gap-x-2 tabular-nums">
      <span className="capitalize">{row.state}</span>
      <span>{sources[row.timeSource]}</span>
      <span>Duration {row.durationMs === null ? 'Unmeasured' : duration(row.durationMs)}</span>
    </p>
    <p className="flex flex-wrap gap-x-2 tabular-nums">
      <span>Begin {clock(row.startMs, true)}</span>
      <span>End {clock(row.endMs, true)}</span>
    </p>
    {row.measured > 0 ? <TokenBreakdown usage={row.usage} /> : <span>Tokens · Unmeasured</span>}
  </section>;
}
