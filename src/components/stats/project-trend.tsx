import { Table } from '@cdk/table';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react';
import type { StatsOverview } from '@/lib/stats-overview';
import { axisStep, linePath, measures, projectLines, sumMeasured, utcDays, type TokenMeasure } from './chart-data';
import { control, count, field, panel, quiet } from './display';

type Line = ReturnType<typeof projectLines>[number];
type Id = Line['id'];
const projectKey = (id: Id) => id === null ? 'unassigned' : 'project-' + id;
const colors = ['#2580cf', '#0d9488', '#ae6ad8', '#cc771b', '#db5574', '#71839e'];
const dashes = ['', '7 3', '3 3', '10 3 2 3', '2 4', '12 4'];
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('en', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('en', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const displayDate = (day: string, full = false) => (full ? fullDate : date).format(new Date(day + 'T00:00:00Z'));

function ProjectFilter({ lines, ids, choose }: {
  lines: Line[]; ids: Id[]; choose: (ids: Id[] | null) => void;
}) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const term = search.trim().toLowerCase();
  const visible = open ? lines.filter(line => line.name.toLowerCase().includes(term)) : [];
  if (lines.length < 2) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}
    className="mt-3 rounded-lg border border-slate-200 text-sm dark:border-slate-700">
    <summary className="cursor-pointer rounded-lg px-3 py-2.5">
      <SlidersHorizontal size={14} aria-hidden className="mr-1 inline-block" />
      Projects · {ids.length} of {count(lines.length)}
    </summary>
    <div className="px-3 pb-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Find a project" placeholder="Find a project" value={search}
          className={field + ' flex-1 basis-44'} onChange={event => setSearch(event.target.value)} />
        <button type="button" className={control} onClick={() => { choose(null); setSearch(''); }}>Reset projects</button>
      </div>
      <p className={quiet + ' my-2 text-xs'}>Compare up to {colors.length} projects. Reset shows the highest counts for this measure.</p>
      <div role="group" aria-label="Choose projects" className="grid max-h-52 gap-x-4 overflow-y-auto overscroll-contain p-1 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map(line => {
          const checked = ids.includes(line.id);
          return <div key={projectKey(line.id)} className="flex min-w-0 items-center gap-2">
            <label className="flex min-h-10 min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" checked={checked} className="size-4 shrink-0"
                disabled={checked ? ids.length === 1 : ids.length >= colors.length}
                onChange={() => choose(checked ? ids.filter(id => id !== line.id) : [...ids, line.id])} />
              <span dir="auto" className="[overflow-wrap:anywhere]">{line.name}</span>
            </label>
            <button type="button" className="min-h-10 text-xs font-medium text-sky-700 dark:text-sky-300"
              aria-label={'Show only ' + line.name} onClick={() => choose([line.id])}>Only</button>
          </div>;
        })}
        {open && !visible.length && <p role="status" className={quiet}>No matching projects.</p>}
      </div>
    </div>
  </details>;
}

function Plot({ lines, dates, cursor, inspect, measure }: {
  lines: Line[]; dates: string[]; cursor: number; inspect: (day: number) => void; measure: TokenMeasure;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const resize = () => setWidth(Math.max(180, element.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const left = 44, right = width - 10, top = 18, bottom = 188;
  const last = dates.length - 1;
  const tickCount = Math.min(last, Math.max(2, Math.floor((right - left) / 92)));
  const step = axisStep(Math.max(0, ...lines.flatMap(line => line.values.map(v => v ?? 0))));
  const x = (index: number) => left + index / last * (right - left);
  const y = (value: number) => bottom - value / (4 * step) * (bottom - top);
  const inspectAt = (clientX: number) => {
    const element = area.current;
    if (element) inspect(Math.round((clientX - element.getBoundingClientRect().left - left) / (right - left) * last));
  };
  const values = lines.map(line => line.name + ' ' + count(line.values[cursor])).join(', ');
  const tipX = Math.max(left + 31, Math.min(right - 31, x(cursor)));
  return <div ref={area} role="slider" tabIndex={0} aria-label="Inspect token day" aria-orientation="horizontal"
    aria-valuemin={1} aria-valuemax={dates.length} aria-valuenow={cursor + 1}
    aria-valuetext={displayDate(dates[cursor], true) + ' UTC, ' + measures[measure] + ', ' + values}
    className="min-w-0 cursor-crosshair touch-pan-y select-none rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.focus({ preventScroll: true });
      inspectAt(event.clientX);
    }}
    onPointerMove={event => {
      if (event.isPrimary && (event.pointerType === 'mouse' || event.buttons)) inspectAt(event.clientX);
    }}
    onKeyDown={event => {
      const positions: Record<string, number> = {
        ArrowLeft: cursor - 1, ArrowDown: cursor - 1, ArrowRight: cursor + 1, ArrowUp: cursor + 1,
        PageDown: cursor - 7, PageUp: cursor + 7, Home: 0, End: last,
      };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      inspect(positions[event.key]);
    }}>
    <svg aria-hidden="true" width="100%" height="230" className={'overflow-visible text-[11px] tabular-nums ' + quiet}>
      {[0, 1, 2, 3, 4].map(i => <g key={i}>
        <line x1={left} x2={right} y1={y(i * step)} y2={y(i * step)} stroke="currentColor" opacity={i ? 0.16 : 0.38} />
        <text x={left - 7} y={y(i * step) + 4} textAnchor="end" fill="currentColor">{compact.format(i * step)}</text>
      </g>)}
      {Array.from({ length: tickCount + 1 }, (_, index) => {
        const day = Math.round(index / tickCount * last);
        return <text key={day} x={x(day)} y={bottom + 23} fill="currentColor"
          textAnchor={day === 0 ? 'start' : day === last ? 'end' : 'middle'}>{displayDate(dates[day])}</text>;
      })}
      <line x1={x(cursor)} x2={x(cursor)} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="3 3" />
      {lines.map(({ id, values: series }, i) => <g key={projectKey(id)} fill={colors[i]}>
        <path data-series={i} d={linePath(series, x, y)} stroke={colors[i]} strokeWidth="2.5"
          strokeDasharray={dashes[i]} strokeLinejoin="round" fill="none" />
        {series.map((value, j) => value !== null && <circle key={j} cx={x(j)} cy={y(value)}
          r={j === cursor ? 5 : dates.length <= 30 || (series[j - 1] == null && series[j + 1] == null) ? 3 : 1.75}
          strokeWidth={j === cursor ? 2 : 0} className="stroke-white dark:stroke-slate-900" />)}
      </g>)}
      <rect x={tipX - 31} y="0" width="62" height="17" rx="5" className="fill-slate-800 dark:fill-slate-200" />
      <text x={tipX} y="12" textAnchor="middle" className="fill-white dark:fill-slate-950">{displayDate(dates[cursor])}</text>
    </svg>
  </div>;
}

export function ProjectTrend({ trend, days, summary }: Pick<StatsOverview, 'trend' | 'days' | 'summary'>) {
  const [measure, setMeasure] = useState<TokenMeasure>('total');
  const [pinned, setPinned] = useState<Id[] | null>(null);
  const [day, setDay] = useState<string>();
  const dates = useMemo(() => utcDays(trend, days), [trend, days]);
  const lines = useMemo(() => projectLines(trend, dates, measure), [trend, dates, measure]);
  const selected = pinned?.map(id => lines.find(line => line.id === id)).filter((line): line is Line => !!line);
  const shown = selected?.length ? selected : lines.slice(0, colors.length);
  const plotted = sumMeasured(shown.map(line => line.total));
  const dated = sumMeasured(lines.map(line => line.total));
  const recorded = summary.usage[measure];
  const outside = recorded === null ? null : recorded - (dated ?? 0);
  const latest = dates.reduce((last, _, i) => shown.some(line => line.values[i] !== null) ? i : last, -1);
  const cursor = day && dates.includes(day) ? dates.indexOf(day) : Math.max(0, latest);
  const inspect = (i: number) => setDay(dates[Math.max(0, Math.min(dates.length - 1, i))]);
  return <section className={panel + ' p-4 sm:p-5'} aria-labelledby="tokens-project">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="tokens-project" className="font-semibold">Tokens by project</h2>
      <select aria-label="Token measure" value={measure} className={field}
        onChange={event => { setMeasure(event.target.value as TokenMeasure); setDay(undefined); }}>
        {Object.entries(measures).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>
    <p className={quiet + ' mt-1 text-xs leading-5'}>
      Tokens per UTC day · {displayDate(dates[0], true)} – {displayDate(dates[days - 1], true)}.
      Only dated usage within this window appears here. Gaps mean no measurement was reported.
    </p>
    {(plotted !== null || !!outside) && <p className={quiet + ' mt-1 text-xs leading-5 tabular-nums'}>
      {plotted !== null && <><strong>{count(plotted)}</strong> {plotted === 1 ? 'token' : 'tokens'} plotted
        {dated !== plotted && <> of {count(dated)} across all projects</>}. </>}
      {outside !== null && outside > 0 && <>{count(outside)} additional {outside === 1 ? 'token is' : 'tokens are'} in
        the session totals with no date or a date outside this window.</>}
    </p>}
    <ProjectFilter lines={lines} ids={shown.map(line => line.id)} choose={ids => { setPinned(ids); setDay(undefined); }} />
    {latest < 0 ? <p role="status" className={quiet + ' my-9 text-center text-sm'}>
      No dated measurements for this selection.
    </p> : <div className="mt-5 grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(20rem,1fr)]">
      <div className="min-w-0">
        <Plot lines={shown} dates={dates} cursor={cursor} inspect={inspect} measure={measure} />
        <p className={'text-center text-xs leading-5 ' + quiet}>Point, tap or use the arrow keys to inspect a day.</p>
      </div>
      <div role="region" aria-label="Daily token details" className="min-w-0 rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
        <div className="flex items-center justify-between gap-1">
          <button type="button" aria-label="Previous day" className={control}
            disabled={cursor === 0} onClick={() => inspect(cursor - 1)}><ChevronLeft size={16} aria-hidden /></button>
          <time dateTime={dates[cursor]} aria-live="polite" className="text-center text-sm font-medium">
            {displayDate(dates[cursor], true)} UTC
          </time>
          <button type="button" aria-label="Next day" className={control}
            disabled={cursor === dates.length - 1} onClick={() => inspect(cursor + 1)}><ChevronRight size={16} aria-hidden /></button>
        </div>
        <Table label="Project token usage" className="mt-3 w-full table-fixed text-right text-xs tabular-nums [overflow-wrap:anywhere]"
          caption={measures[measure] + ' by project for ' + dates[cursor] + ' and the selected window'}
          headClassName={quiet} columns={[
            { key: 'project', header: 'Project', className: 'w-[38%] text-left font-medium' },
            { key: 'day', header: 'This day', className: 'font-medium' },
            { key: 'period', header: days + ' days', className: 'font-medium' },
          ]}>
          {shown.map((line, i) => <tr key={projectKey(line.id)} className="align-top">
            <th scope="row" className="pt-3 text-left font-medium">
              <span className="flex items-center gap-1.5">
                <svg width="18" height="8" aria-hidden className="shrink-0">
                  <line x1="0" y1="4" x2="18" y2="4" stroke={colors[i]} strokeDasharray={dashes[i]} strokeWidth="3" />
                </svg><bdi>{line.name}</bdi>
              </span>
            </th>
            <td className="pl-1 pt-3 font-semibold">{count(line.values[cursor])}</td>
            <td className={'pl-1 pt-3 ' + quiet}>{count(line.total)}</td>
          </tr>)}
        </Table>
      </div>
    </div>}
  </section>;
}
