import Link from 'next/link';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import type { SessionInsight } from '@/lib/stats-overview';
import { count, duration, link, panel, percent, quiet } from './display';

const orders = {
  recent: 'Most recent', timed: 'Most measured time', waiting: 'Most waiting time',
  tokens: 'Most tokens', failures: 'Most failures', retries: 'Most retries',
};
type Sort = keyof typeof orders;
function metric(session: SessionInsight, sort: Sort) {
  switch (sort) {
    case 'recent': return Date.parse(session.last_active);
    case 'timed': return session.timed_ms ?? -1;
    case 'waiting': return session.wait_ms ?? -1;
    case 'tokens': return session.usage.total ?? -1;
    case 'failures': return session.failures ?? -1;
    case 'retries': return session.retries ?? -1;
  }
}

function SessionRow({ session, maxTime, maxTokens }: {
  session: SessionInsight; maxTime: number; maxTokens: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const label = useId();
  const details = useId();
  const { usage, timed_ms, wait_ms, last_active, title } = session;
  const extra = [
    ['Elapsed time', duration(session.elapsed_ms)],
    ['Time unmeasured', duration(session.unmeasured_ms)],
    ['Tool calls', count(session.tools)],
    ['Failures', count(session.failures)],
    ['Retries', count(session.retries)],
    ['Input', count(usage.input)],
    ['Cached input', count(usage.cached)],
    ['Output', count(usage.output)],
    ['Reasoning output', count(usage.reasoning)],
  ];
  return <li className="space-y-2 px-4 py-3 sm:px-5">
    <div className="grid min-w-0 items-center gap-x-5 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,0.7fr)_auto]">
      <div className="min-w-0 sm:col-span-2 lg:col-span-1">
        <h3 id={label} className="text-sm font-semibold [overflow-wrap:anywhere]" dir="auto">{title}</h3>
        <p className={`mt-1 text-xs ${quiet}`}>Active{' '}
          <time dateTime={last_active}>{new Date(last_active).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
        </p>
      </div>
      <div className="space-y-1 text-xs tabular-nums">
        <p className="flex flex-wrap items-baseline justify-between gap-x-1">
          <span className={quiet}>Measured</span><strong className="font-medium">{duration(timed_ms)}</strong>
        </p>
        <div aria-hidden className="h-2 overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
          {timed_ms !== null && <div className="h-full rounded-sm bg-sky-600 dark:bg-sky-400" style={{ width: percent(timed_ms, maxTime) }}>
            {wait_ms !== null && <div className="h-full rounded-sm bg-amber-500" style={{ width: percent(wait_ms, timed_ms) }} />}
          </div>}
        </div>
        <p className={`flex flex-wrap justify-between gap-x-1 ${quiet}`}>
          <span className="inline-flex items-center gap-1"><span aria-hidden className="h-2 w-2 rounded-sm bg-amber-500" />Waiting</span>
          <span>{duration(wait_ms)}</span>
        </p>
      </div>
      <div className="space-y-1 text-xs tabular-nums">
        <p className="flex flex-wrap items-baseline justify-between gap-x-1">
          <span className={quiet}>Tokens</span><strong className="font-medium">{count(usage.total)}</strong>
        </p>
        <div aria-hidden className="h-2 overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
          {usage.total !== null && <div className="h-full rounded-sm bg-teal-600 dark:bg-teal-400" style={{ width: percent(usage.total, maxTokens) }} />}
        </div>
        <p className={quiet}>{session.failures === null && session.retries === null
          ? 'Failures and retries · Unmeasured'
          : <>
            {session.failures === null ? 'Failures unmeasured' : count(session.failures)+(session.failures === 1 ? ' failure' : ' failures')}
            {' · '}
            {session.retries === null ? 'Retries unmeasured' : count(session.retries)+(session.retries === 1 ? ' retry' : ' retries')}
          </>}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 sm:col-span-2 lg:col-span-1 lg:flex-col lg:items-end">
        <Link href={`/dashboard?session=${encodeURIComponent(session.id)}&stats=1`} prefetch={false}
          className={link} aria-describedby={label}>View timeline <ArrowRight size={15} aria-hidden /></Link>
        <button type="button" aria-expanded={expanded} aria-controls={details} aria-describedby={label}
          className={`inline-flex min-h-10 items-center gap-1 rounded text-sm font-medium hover:underline ${quiet}`}
          onClick={() => setExpanded(value => !value)}>
          Details <ChevronDown size={14} aria-hidden className={expanded ? 'rotate-180' : ''} />
        </button>
      </div>
    </div>
    <div id={details} hidden={!expanded} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {extra.map(([name, value]) => <div key={name}>
          <dt className={`text-xs ${quiet}`}>{name}</dt>
          <dd className="mt-0.5 text-sm font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>)}
      </dl>
    </div>
  </li>;
}

export function SessionComparison({ sessions }: { sessions: SessionInsight[] }) {
  const [sort, setSort] = useState<Sort>('recent');
  const sorted = [...sessions].sort((a, b) => metric(b, sort) - metric(a, sort));
  const maxTime = Math.max(...sessions.map(s => s.timed_ms ?? 0));
  const maxTokens = Math.max(...sessions.map(s => s.usage.total ?? 0));
  return <section className={panel} aria-labelledby="compare-sessions">
    <div className="border-b border-slate-200 p-4 sm:px-5 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="compare-sessions" className="font-semibold">Compare sessions</h2>
        <label className={`flex max-w-full items-center gap-2 text-sm ${quiet}`}>Sort by
          <select aria-label="Sort sessions" value={sort} onChange={event => setSort(event.target.value as Sort)}
            className="min-h-10 min-w-0 rounded-md border border-slate-300 bg-white px-2 text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-white">
            {Object.entries(orders).map(([value, caption]) => <option key={value} value={value}>{caption}</option>)}
          </select>
        </label>
      </div>
      <p className={`mt-2 text-xs leading-5 ${quiet}`}>Bars compare time and tokens with the largest value in each column. Amber shows the portion spent waiting. Unmeasured means no measurement was reported.</p>
    </div>
    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
      {sorted.map(session => <SessionRow key={session.id} session={session} maxTime={maxTime} maxTokens={maxTokens} />)}
    </ul>
  </section>;
}
