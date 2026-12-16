import { useId, useRef, useState } from 'react';
import { Check, Timer } from 'lucide-react';
import { laneInfo } from '@/components/dashboard/activity-labels';
import type { ActionInsight, StatsSummary } from '@/lib/stats-overview';
import { sectors, share, sumMeasured } from './chart-data';
import { active, control, count, coverage, duration, panel, quiet } from './display';

type Slice = {
  id: string;
  label: string;
  value: number | null;
  color: string;
  caption: string;
  description: string;
  wait?: boolean;
};
type DistributionProps = { name: string; rows: Slice[]; format: (n: number | null) => string };

function Pie({ name, rows, format }: DistributionProps) {
  const [selection, setSelection] = useState<string>();
  const [hover, setHover] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const detail = useId();
  const { paths, total } = sectors(rows.map(row => row.value));
  const selected = rows.find(row => row.id === selection) ?? rows.find(row => row.value) ?? rows[0];
  function choose(i: number) {
    setSelection(rows[i].id);
    const container = list.current;
    const item = container?.children[i];
    if (container && item instanceof HTMLElement) {
      const top = item.offsetTop;
      if (top < container.scrollTop || top + item.offsetHeight > container.scrollTop + container.clientHeight) {
        container.scrollTop = top - (container.clientHeight - item.offsetHeight) / 2;
      }
    }
  }
  const fraction = share(selected.value, total);
  return <div role="group" aria-label={name + ' pie chart'} className="mt-3">
    <div className="grid items-center gap-3 sm:grid-cols-[minmax(9rem,0.85fr)_minmax(0,1.35fr)]">
      <div className="text-center">
        {/* Every pointer target has an equivalent button in the adjacent
            legend, including entries too small to select on the graphic. */}
        <svg aria-hidden="true" viewBox="0 0 200 200" className="mx-auto w-full max-w-[12rem]">
          {!total && <circle cx="100" cy="100" r="90" className="fill-slate-100 dark:fill-slate-800" />}
          {rows.map((row, i) => {
            const path = paths[i];
            const highlighted = row.id === (hover ?? selected.id);
            return path && <path key={row.id} d={path} data-slice={row.id} fill={row.color}
              className="cursor-pointer stroke-white dark:stroke-slate-900" strokeWidth="1.4"
              opacity={highlighted ? 1 : 0.78} transform={highlighted ? 'translate(-5 -5) scale(1.05)' : undefined}
              onPointerEnter={() => setHover(row.id)} onPointerLeave={() => setHover(undefined)}
              onClick={() => choose(i)}>
              <title>{row.label + ' · ' + format(row.value) + ' · ' + share(row.value, total)}</title>
            </path>;
          })}
        </svg>
        <div className="text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">{format(total)}</div>
        <div className={'mt-0.5 text-xs ' + quiet}>{name === 'Token use' ? 'Input + output' : 'Sum of action times'}</div>
      </div>
      <div ref={list} role="group" aria-label={name + ' legend'}
        className="relative max-h-[16rem] min-w-0 space-y-1 overflow-y-auto overscroll-contain p-1">
        {rows.map((row, i) => {
          const current = selected.id === row.id;
          return <button key={row.id} type="button" aria-controls={detail} aria-pressed={current}
            onClick={() => choose(i)} onPointerEnter={() => setHover(row.id)} onPointerLeave={() => setHover(undefined)}
            onFocus={() => setHover(row.id)} onBlur={() => setHover(undefined)}
            className={'block w-full rounded-lg px-2 py-1.5 text-left text-xs ' +
              (current ? active : 'hover:bg-slate-50 dark:hover:bg-slate-800')}>
            <span className="flex items-center gap-2">
              <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: row.color }} />
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{row.label}</span>
              {row.wait && <Timer size={13} aria-label="Wait" />}
              <span className="ml-auto flex items-center gap-1 font-medium tabular-nums">
                {current && <Check size={13} aria-hidden />}{share(row.value, total) ?? '—'}
              </span>
            </span>
            <span className={'mt-0.5 flex flex-wrap justify-between gap-x-2 pl-[1.125rem] tabular-nums ' + quiet}>
              <span>{format(row.value)}</span><span>{row.caption}</span>
            </span>
          </button>;
        })}
      </div>
    </div>
    <div id={detail} role="region" aria-label={name + ' details'} aria-live="polite"
      className="mt-3 rounded-lg bg-slate-50 px-3 py-2.5 text-xs leading-5 dark:bg-slate-950">
      <p className="font-semibold tabular-nums">
        {selected.label} · {format(selected.value)}{fraction && ' · ' + fraction}
      </p>
      <p className={quiet}>{selected.description}</p>
    </div>
  </div>;
}

export function Actions({ actions }: { actions: ActionInsight[] }) {
  const [waits, setWaits] = useState(false);
  const rows = actions.filter(row => !waits || laneInfo[row.lane].wait)
    .sort((a, b) => (b.duration_ms ?? -1) - (a.duration_ms ?? -1) || b.count - a.count)
    .map(({ lane, count: events, timed, duration_ms }) => {
      const { label, wait, color, hint } = laneInfo[lane];
      return { id: lane, label, wait, color, value: duration_ms, description: hint,
        caption: count(timed) + ' of ' + count(events) + ' timed' };
    });
  return <section className={panel + ' p-4 sm:p-5'} aria-labelledby="time-by-action">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="time-by-action" className="font-semibold">Time by action</h2>
      <button type="button" aria-pressed={waits} onClick={() => setWaits(!waits)}
        className={control + ' aria-pressed:border-sky-500 aria-pressed:bg-sky-50 dark:aria-pressed:bg-sky-950'}>
        <Timer size={15} aria-hidden /> Waits only
      </button>
    </div>
    <p className={'mt-2 text-xs leading-5 ' + quiet}>
      Slices divide the sum of {waits ? 'wait' : 'action'} times. Overlaps count once within each action per session.
      Different actions can overlap, so their sum can exceed measured time.
    </p>
    {rows.length ? <Pie key={String(waits)} name="Time by action" rows={rows} format={duration} />
      : <p role="status" className={'my-10 text-center text-sm ' + quiet}>
        {waits ? 'No waiting actions recorded.' : 'No actions recorded.'}
      </p>}
  </section>;
}

export function Tokens({ summary: { usage, coverage: measured }, total }: { summary: StatsSummary; total: number }) {
  const rows = [
    { id: 'input', label: 'Input', value: usage.input, color: '#1976bc', caption: coverage(measured.input, total),
      description: 'Cached input · ' + count(usage.cached) + ' · ' + coverage(measured.cached, total) + '.' },
    { id: 'output', label: 'Output', value: usage.output, color: '#0d9488', caption: coverage(measured.output, total),
      description: 'Reasoning output · ' + count(usage.reasoning) + ' · ' + coverage(measured.reasoning, total) + '.' },
  ];
  return <section className={panel + ' p-4 sm:p-5'} aria-labelledby="token-use">
    <div className="flex min-h-10 items-center justify-between gap-2">
      <h2 id="token-use" className="font-semibold">Token use</h2>
      <span className={'text-xs ' + quiet}>Tokens</span>
    </div>
    <p className={'mt-2 text-xs leading-5 ' + quiet}>
      Shares use reported input and output. Choose a slice to inspect cached input or reasoning output.
      Both are already included in their parent counts.
    </p>
    <Pie name="Token use" rows={rows} format={count} />
    {usage.total !== sumMeasured([usage.input, usage.output]) &&
      <p className={'mt-2 text-xs leading-5 ' + quiet}>The recorded total and the input and output breakdown have different coverage.</p>}
  </section>;
}
