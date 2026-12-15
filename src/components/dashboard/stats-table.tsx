import { CornerDownRight, Layers, MessageSquare, Wrench, Cpu } from 'lucide-react';
import type { KeyboardEvent, RefObject } from 'react';
import type { Timeline } from '@/lib/stats/timeline.mjs';
import { clock, duration, kinds, position, type Entry } from './stats-display';
import styles from './session-stats.module.css';

const marks = {
  round: { icon: Layers, color: 'bg-slate-500 dark:bg-slate-400' },
  message: { icon: MessageSquare, color: 'bg-sky-600 dark:bg-sky-400' },
  model: { icon: Cpu, color: 'bg-emerald-600 dark:bg-emerald-400' },
  tool: { icon: Wrench, color: 'bg-violet-600 dark:bg-violet-400' },
};

function Axis({ timeline }: { timeline: Timeline }) {
  const span = timeline.elapsedMs;
  return <>
    <span className="sr-only">Waterfall</span>
    {span === null || span === 0
      ? <span className="block text-center">{span === null ? 'Time' : '0 ms'}</span>
      : <div className="flex justify-between gap-1 text-[10px] tabular-nums" aria-hidden="true">
        <span>0</span>
        <span className={styles.midpoint}>{duration(Math.round(span / 2))}</span>
        <span>{duration(span)}</span>
      </div>}
  </>;
}

function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = event.currentTarget.closest('tbody')?.querySelectorAll<HTMLButtonElement>('[data-stats-kind]');
  if (!buttons) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : index + (event.key === 'ArrowDown' ? 1 : -1);
  const target = buttons[next];
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest' });
}

type Props = {
  timeline: Timeline;
  entries: Entry[];
  selected?: string;
  target: RefObject<HTMLButtonElement>;
  choose: (key: string) => void;
};

export function StatsTable({ timeline, entries, selected, target, choose }: Props) {
  return <table aria-label="Session timeline" className={`${styles.table} w-full table-fixed border-separate border-spacing-0 text-left text-xs`}>
    <thead className="sticky top-0 z-10 bg-slate-100 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      <tr>
        <th scope="col" className={styles.event}>Event</th>
        <th scope="col" className={styles.clock}>Begin</th>
        <th scope="col" className={styles.clock}>End</th>
        <th scope="col" className={styles.duration}>Duration</th>
        <th scope="col" className={styles.tokens}>Tokens</th>
        <th scope="col"><Axis timeline={timeline} /></th>
      </tr>
    </thead>
    <tbody>
      {entries.map(({ row, label, detail }, index) => {
        const active = selected === row.key;
        const group = row.kind === 'round';
        const { icon: Icon, color } = marks[row.kind];
        const bar = position(row, timeline);
        const elapsed = duration(row.durationMs);
        const tokens = row.usage.total?.toLocaleString() ?? '—';
        const title = `${detail} · ${row.state}\nBegin ${clock(row.startMs, true)} · End ${clock(row.endMs, true)}\nDuration ${elapsed} · Tokens ${tokens}`;
        return <tr key={row.key} title={title} onClick={() => choose(row.key)}
          className={`cursor-pointer tabular-nums hover:bg-sky-50 focus-within:outline focus-within:-outline-offset-2 focus-within:outline-sky-500 dark:hover:bg-sky-950/50 ${
            active ? 'bg-sky-100 text-sky-950 dark:bg-sky-900 dark:text-sky-50' :
            group ? 'bg-slate-50 font-semibold dark:bg-slate-900' : ''}`}>
          <th scope="row">
            <button type="button" data-stats-kind={row.kind} data-message-ordinal={row.ordinal}
              aria-label={`${kinds[row.kind]} · ${detail} · ${row.state}`} aria-pressed={active}
              ref={active ? target : undefined} onKeyDown={event => moveFocus(event, index)}
              className="flex min-h-9 w-full scroll-mt-9 items-center gap-1.5 rounded text-left focus-visible:outline-sky-600">
              {!group && <CornerDownRight aria-hidden="true" size={12} className={`${styles.indent} shrink-0 text-slate-400`} />}
              <Icon aria-hidden="true" size={14} className="shrink-0" />
              <span className="truncate">{label}</span>
              {row.state === 'failed' && <strong aria-hidden="true" className="text-rose-600 dark:text-rose-400">!</strong>}
            </button>
          </th>
          <td className={styles.clock}>{clock(row.startMs)}</td>
          <td className={styles.clock}>{clock(row.endMs)}</td>
          <td className={styles.duration}>{elapsed}</td>
          <td className={styles.tokens}>{tokens}</td>
          <td>
            <div aria-hidden="true" className={`${styles.track} relative h-9 text-slate-200 dark:text-slate-700`}>
              {bar && (bar.width > 0
                ? <span data-timing="span" className={`absolute top-1/2 min-w-[2px] -translate-y-1/2 rounded-sm ${group ? 'h-1.5' : 'h-2.5'} ${color}`}
                  style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
                : <span data-timing="point" className={`absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] ${color}`}
                  style={{ left: `${bar.left}%` }} />)}
            </div>
          </td>
        </tr>;
      })}
    </tbody>
  </table>;
}
