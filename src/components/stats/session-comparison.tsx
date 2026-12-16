import Link from 'next/link';
import { ArrowDown, ArrowRight, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { SessionInsight, StatsOverview, StatsPage, StatsSort } from '@/lib/stats-overview';
import { share } from './chart-data';
import { control, count, duration, field, link, panel, quiet } from './display';
import { PartialTokenCoverage } from './partial-usage';
import { ContextUsagePanel } from './context-usage';
import { timelinePath } from './query';
import type { SessionHealth } from '@/lib/session-health/contract';
import { HealthSummary } from '@/components/session-health/summary';
import { useHealth } from '@/components/session-health/use-health';

const labels = {
  title: 'Session', recent: 'Last active', timed: 'Measured', waiting: 'Waiting',
  tokens: 'Tokens', tools: 'Tools', failures: 'Failures', retries: 'Retries',
} satisfies Record<StatsSort, string>;
const columns = Object.keys(labels) as StatsSort[];
const widths = ['21%', '12%', '10%', '10%', '10%', '8%', '8%', '8%', '13%'];

function SessionRow({ session, days, expanded, toggle, health }: {
  days: StatsOverview['days'];
  session: SessionInsight; expanded: boolean; toggle: () => void; health?: SessionHealth;
}) {
  const label = useId();
  const details = useId();
  const { title, last_active, usage, timed_ms, wait_ms } = session;
  const metrics = [
    ['timed', duration(timed_ms)], ['waiting', duration(wait_ms)], ['tokens', count(usage.total)],
    ['tools', count(session.tools)], ['failures', count(session.failures)], ['retries', count(session.retries)],
  ] as const;
  const extra = [
    ['Elapsed time', duration(session.elapsed_ms)], ['Time unmeasured', duration(session.unmeasured_ms)],
    ['Waiting share of measured time', share(wait_ms, timed_ms) ?? 'Unmeasured'],
    ['Input', count(usage.input)], ['Cached input', count(usage.cached)],
    ['Output', count(usage.output)], ['Reasoning output', count(usage.reasoning)],
  ];
  const active = new Date(last_active);
  return <>
    <tr role="row" className="grid grid-cols-3 items-start gap-y-3 border-t border-slate-200 p-3 text-xs tabular-nums dark:border-slate-800 sm:px-5 lg:table-row lg:hover:bg-slate-50 dark:lg:hover:bg-slate-800/50">
      <th scope="row" role="rowheader" className="col-span-3 min-w-0 text-left [overflow-wrap:anywhere] lg:py-3 lg:pl-5 lg:pr-2">
        <h3 id={label} className={'text-sm font-semibold ' + (expanded ? '' : 'line-clamp-2')} dir="auto">{title}</h3>
        <span dir="auto" className={'mt-1 font-normal ' + quiet + (expanded ? ' block' : ' line-clamp-1')}>
          {session.project_name ?? 'Unassigned'}
        </span>
        {health && <span className="mt-1 block" data-session-health><HealthSummary data={health} /></span>}
      </th>
      <td role="cell" className={'col-span-3 min-w-0 text-left lg:px-1 lg:py-3 ' + quiet}>
        <span className="lg:hidden">Active </span>
        <time dateTime={last_active}>
          {active.toLocaleDateString(undefined, { dateStyle: 'medium' })}{' '}
          <span className="lg:mt-1 lg:block">{active.toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>
        </time>
      </td>
      {metrics.map(([id, value]) => <td key={id} role="cell" data-metric={id}
        className="min-w-0 pr-1 text-left [overflow-wrap:anywhere] lg:px-1 lg:py-3 lg:text-right">
        <span className={'mb-1 block lg:hidden ' + quiet}>{labels[id]}</span>
        <span className={value === 'Unmeasured' ? quiet + ' text-[11px]' :
          id === 'failures' && session.failures ? 'font-semibold text-rose-700 dark:text-rose-300' : 'font-medium'}>{value}</span>
        {id === 'tokens' && usage.total !== null && session.partial.missing_total > 0 &&
          <span className="block text-[11px] text-amber-800 dark:text-amber-300">Partial</span>}
      </td>)}
      <td role="cell" className="col-span-3 lg:py-1 lg:pl-1 lg:pr-4">
        <div className="flex flex-wrap items-center justify-between gap-x-1 lg:flex-col lg:items-end">
          <Link href={timelinePath(session.id, days)} prefetch={false}
            className={link + ' lg:min-h-8 lg:text-xs'} aria-describedby={label}>
            View timeline <ArrowRight size={14} aria-hidden />
          </Link>
          <button type="button" aria-expanded={expanded} aria-controls={details} aria-describedby={label}
            className={'inline-flex min-h-10 items-center gap-1 rounded text-sm font-medium hover:underline lg:min-h-8 lg:text-xs ' + quiet}
            onClick={toggle}>Details <ChevronDown size={14} aria-hidden className={expanded ? 'rotate-180' : ''} /></button>
        </div>
      </td>
    </tr>
    <tr id={details} hidden={!expanded} role="row" className={expanded ? 'block lg:table-row' : 'hidden'}>
      <td role="cell" colSpan={widths.length} className="block px-3 pb-3 lg:table-cell lg:px-5">
        {expanded && <div role="region" aria-labelledby={label} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {extra.map(([name, value]) => <div key={name}>
              <dt className={'text-xs ' + quiet}>{name}</dt>
              <dd className="mt-1 text-sm font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
            </div>)}
          </dl>
          <PartialTokenCoverage partial={session.partial} />
          <ContextUsagePanel sessionId={session.id} />
          <p className={'mt-3 text-xs leading-5 ' + quiet}>
            Cached input and reasoning output are subsets. Waiting is part of measured time.
            Elapsed time spans reported events. The timeline can extend to additional message timestamps.
          </p>
        </div>}
      </td>
    </tr>
  </>;
}

export type ComparisonProps = {
  data: StatsOverview;
  pending: boolean;
  change: (next: StatsPage) => void;
};

export function SessionComparison({ data, pending, change }: ComparisonProps) {
  const { sessions, page, limit, sort, order, total, has_more } = data;
  const health = useHealth(sessions.map(session => session.id));
  const [expanded, setExpanded] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const jump = useRef(false);
  const pages = Math.ceil(total / limit);
  const start = (page - 1) * limit;
  const SortIcon = order === 'asc' ? ArrowUp : ArrowDown;
  useEffect(() => {
    if (pending || !jump.current) return;
    jump.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  }, [pending, data]);
  function request(next: Partial<StatsPage>) {
    if (pending) return;
    setExpanded(null);
    jump.current = next.page !== undefined;
    change({ limit, sort, order, page: 1, ...next });
  }
  function by(column: StatsSort) {
    const direction = column === sort ? (order === 'asc' ? 'desc' : 'asc') : column === 'title' ? 'asc' : 'desc';
    request({ sort: column, order: direction });
  }
  return <section className={panel} aria-labelledby="compare-sessions">
    <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
      <div>
        <h2 id="compare-sessions" ref={heading} tabIndex={-1} className="scroll-mt-24 font-semibold">Compare sessions</h2>
        <p role="status" className={'mt-1 text-xs ' + quiet}>{pending ? 'Updating sessions…' :
          count(start + 1) + '–' + count(start + sessions.length) + ' of ' + count(total) + (total === 1 ? ' session' : ' sessions')}</p>
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <label className={'flex min-w-0 items-center gap-2 text-sm ' + quiet}>Sort
          <select aria-label="Sort sessions" value={sort} onChange={event => by(event.target.value as StatsSort)}
            aria-disabled={pending} className={field}>
            {columns.map(column => <option key={column} value={column}>{labels[column]}</option>)}
          </select>
        </label>
        <button type="button" className={control} aria-disabled={pending} onClick={() => by(sort)}
          aria-label={order === 'asc' ? 'Sort descending' : 'Sort ascending'}>
          <SortIcon size={16} aria-hidden /><span className="hidden sm:inline">{order === 'asc' ? 'Ascending' : 'Descending'}</span>
        </button>
        <label className={'flex items-center gap-2 text-sm ' + quiet}>Rows
          <select aria-label="Sessions per page" value={limit} aria-disabled={pending} className={field}
            onChange={event => request({ limit: Number(event.target.value) as StatsPage['limit'] })}>
            {[10, 25, 50].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
    </div>
    <table role="table" aria-label="Session comparison" aria-busy={pending}
      className={'block w-full table-fixed text-left lg:table ' + (pending ? 'opacity-60' : '')}>
      <colgroup className="hidden lg:table-column-group">
        {widths.map((width, i) => <col key={i} style={{ width }} />)}
      </colgroup>
      <thead role="rowgroup" className="hidden bg-slate-50 text-xs lg:table-header-group dark:bg-slate-950">
        <tr role="row">
          {columns.map((column, i) => <th key={column} scope="col"
            aria-sort={column !== sort ? undefined : order === 'asc' ? 'ascending' : 'descending'}
            className={i === 0 ? 'pl-5' : 'px-1 ' + (i > 1 ? 'text-right' : '')}>
            <button type="button" aria-disabled={pending} aria-label={'Sort by ' + labels[column].toLowerCase()}
              onClick={() => by(column)} className="inline-flex min-h-10 items-center gap-0.5 font-medium hover:underline">
              {labels[column]}{sort === column && <SortIcon size={12} aria-hidden />}
            </button>
          </th>)}
          <th scope="col"><span className="sr-only">Session actions</span></th>
        </tr>
      </thead>
      <tbody role="rowgroup" className="block lg:table-row-group">
        {sessions.map(session => <SessionRow key={session.id} session={session} expanded={expanded === session.id}
          days={data.days} health={health.items?.get(session.id)}
          toggle={() => setExpanded(expanded === session.id ? null : session.id)} />)}
      </tbody>
    </table>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-3 sm:px-5 dark:border-slate-800">
      <p className={quiet + ' text-xs'}>Unmeasured values sort last. Times are local.</p>
      <nav aria-label="Session pages" className="flex min-w-0 flex-wrap items-center gap-1">
        {([['First page', ChevronsLeft, 1], ['Previous page', ChevronLeft, page - 1]] as const).map(([name, Icon, next]) =>
          <button type="button" key={name} className={control} aria-label={name} disabled={page === 1 || pending}
            onClick={() => request({ page: next })}><Icon size={16} aria-hidden /></button>)}
        <span className="mx-1 text-xs tabular-nums">{count(page)} of {count(pages)}</span>
        {([['Next page', ChevronRight, page + 1], ['Last page', ChevronsRight, pages]] as const).map(([name, Icon, next]) =>
          <button type="button" key={name} className={control} aria-label={name} disabled={!has_more || pending}
            onClick={() => request({ page: next })}><Icon size={16} aria-hidden /></button>)}
      </nav>
    </footer>
  </section>;
}
