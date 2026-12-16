import { useState } from 'react';
import { ChevronDown, Clock3, Coins, Hourglass, MessagesSquare } from 'lucide-react';
import type { ActionInsight, SessionInsight, StatsOverview } from '@/lib/stats-overview';
import { laneInfo } from '@/components/dashboard/activity-labels';
import { count, duration, panel, percent, quiet, reported } from './display';
import { SessionComparison } from './session-comparison';

function Totals({ sessions }: { sessions: SessionInsight[] }) {
  const timed = reported(sessions, s => s.timed_ms);
  const waiting = reported(sessions, s => s.wait_ms);
  const tokens = reported(sessions, s => s.usage.total);
  const paired = sessions.filter(s => s.timed_ms !== null && s.wait_ms !== null);
  const measured = reported(paired, s => s.timed_ms).total;
  const waits = reported(paired, s => s.wait_ms).total;
  const share = measured && waits !== null
    ? (waits / measured).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 }) : null;
  const figures = [
    { label: 'Sessions', icon: MessagesSquare, value: count(sessions.length), caption: 'Personal · unarchived' },
    { label: 'Measured time', icon: Clock3, value: duration(timed.total), caption: timed.coverage },
    { label: 'Time waiting', icon: Hourglass, value: duration(waiting.total), caption: waiting.coverage },
    { label: 'Recorded tokens', icon: Coins, value: count(tokens.total), caption: tokens.coverage },
  ];
  return <div className={`${panel} overflow-hidden`}>
    <dl className="grid grid-cols-2 lg:grid-cols-4">
    {figures.map(({ label, icon: Icon, value, caption }, i) =>
      <div key={label} className={`min-w-0 border-slate-200 p-3 sm:p-5 dark:border-slate-800 ${i >= 2 ? 'border-t lg:border-t-0' : ''} ${i % 2 ? 'border-l' : i ? 'lg:border-l' : ''}`}>
        <dt className={`flex items-center gap-1.5 text-xs font-medium sm:text-sm ${quiet}`}>
          <Icon size={15} aria-hidden className="hidden shrink-0 text-sky-600 dark:text-sky-300 min-[360px]:block" />{label}
        </dt>
        <dd className="mt-2 tabular-nums">
          <span className="block text-base font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">{value}</span>
          <span className={`mt-1 block text-xs ${quiet}`}>{caption}</span>
        </dd>
      </div>)}
    </dl>
    <p className={`border-t border-slate-200 px-3 py-2 text-xs leading-5 dark:border-slate-800 sm:px-5 ${quiet}`}>
      Measured time includes waits and counts overlapping actions once per session.
      {share && <> Waiting accounted for <strong>{share}</strong> of measured time in the {paired.length} {paired.length === 1 ? 'session' : 'sessions'} with both measurements.</>}
    </p>
  </div>;
}

function Actions({ actions }: { actions: ActionInsight[] }) {
  const [waits, setWaits] = useState(false);
  const [all, setAll] = useState(false);
  const rows = actions.filter(action => !waits || laneInfo[action.lane].wait)
    .sort((a, b) => (b.duration_ms ?? -1) - (a.duration_ms ?? -1) || b.count - a.count);
  const visible = all ? rows : rows.slice(0, 6);
  const maximum = rows[0]?.duration_ms ?? 0;
  return <section className={`${panel} p-4 sm:p-5`} aria-labelledby="time-by-action">
    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3">
      <h2 id="time-by-action" className="font-semibold">Time by action</h2>
      <button type="button" aria-pressed={waits} onClick={() => { setWaits(!waits); setAll(false); }}
        className={`min-h-9 rounded-md border px-2.5 text-xs font-medium ${waits
          ? 'border-sky-600 bg-sky-50 text-sky-800 dark:border-sky-500 dark:bg-sky-950 dark:text-sky-200'
          : 'border-slate-200 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'}`}>
        Waits only
      </button>
    </div>
    <p className={`text-xs leading-5 ${quiet}`}>Each bar compares with the longest shown. Overlaps within one action count once per session. Different actions can overlap.</p>
    <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
      {visible.map(({ lane, count: events, timed, duration_ms }) => {
        const { label, color, hint, wait } = laneInfo[lane];
        return <details key={lane} className="group">
          <summary className="cursor-pointer list-none rounded py-2 text-sm">
            <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <ChevronDown size={14} aria-hidden className={`group-open:rotate-180 ${quiet}`} />
                <span className="font-medium">{label}</span>
                {wait && <span className="rounded bg-amber-50 px-1.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">Wait</span>}
              </span>
              <span className="ml-auto font-medium tabular-nums">{duration(duration_ms)}</span>
            </span>
            <span className="mt-1 flex items-center gap-3 pl-5">
              <span aria-hidden className="h-2 min-w-0 flex-1 overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
                {duration_ms !== null && <span className="block h-full rounded-sm" style={{ backgroundColor: color, width: percent(duration_ms, maximum) }} />}
              </span>
              <span className={`text-xs tabular-nums ${quiet}`}>{count(timed)} of {count(events)} timed</span>
            </span>
          </summary>
          <p className={`pb-3 pl-5 text-xs leading-5 ${quiet}`}>{hint}</p>
        </details>;
      })}
    </div>
    {!rows.length && <p role="status" className={`mt-5 text-sm ${quiet}`}>
      {waits ? 'No waiting actions recorded.' : 'No actions recorded.'}
    </p>}
    {rows.length > 6 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)}
      className="mt-2 min-h-10 rounded text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
      {all ? 'Show fewer actions' : `Show all ${rows.length} action types`}
    </button>}
  </section>;
}

function Tokens({ sessions }: { sessions: SessionInsight[] }) {
  const groups = [
    { label: 'Input', value: reported(sessions, s => s.usage.input), subset: 'Cached input', part: reported(sessions, s => s.usage.cached), color: 'bg-sky-600 dark:bg-sky-400' },
    { label: 'Output', value: reported(sessions, s => s.usage.output), subset: 'Reasoning output', part: reported(sessions, s => s.usage.reasoning), color: 'bg-teal-600 dark:bg-teal-400' },
  ];
  const max = Math.max(...groups.map(group => group.value.total ?? 0));
  return <section aria-labelledby="token-use" className={`${panel} p-4 sm:p-5`}>
    <h2 id="token-use" className="mb-2 font-semibold">Token use</h2>
    <p className={`text-xs leading-5 ${quiet}`}>Only reported counts are included. Cached tokens belong to input. Reasoning tokens belong to output.</p>
    <dl className="mt-4 space-y-5 tabular-nums">
      {groups.map(({ label, value, color, subset, part }) => <div key={label}>
        <dt className="text-sm font-medium">{label}</dt>
        <dd>
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2">
            <strong className="text-lg font-semibold">{count(value.total)}</strong>
            <span className={`text-xs ${quiet}`}>{value.coverage}</span>
          </div>
          <div aria-hidden className="mb-2 mt-1.5 h-2.5 overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
            {value.total !== null && <div className={`h-full rounded-sm ${color}`} style={{ width: percent(value.total, max) }} />}
          </div>
          <div className={`flex flex-wrap items-center justify-between gap-x-2 text-xs ${quiet}`}>
            <span>{subset} <strong>{count(part.total)}</strong></span>
            <span>{part.coverage}</span>
          </div>
        </dd>
      </div>)}
    </dl>
  </section>;
}

export function Overview({ data }: { data: StatsOverview }) {
  const { sessions, actions, limit, has_more } = data;
  if (!sessions.length) return <section className={`${panel} px-4 py-10 text-center`}>
    <h2 className="font-semibold">No recent personal sessions</h2>
    <p className={`mt-2 text-sm ${quiet}`}>No unarchived sessions were active in the last {data.days} days.</p>
  </section>;
  return <>
    {has_more && <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-950 dark:text-sky-200">
      Showing the {limit} most recently active sessions. Totals cover this selection only.
    </p>}
    <Totals sessions={sessions} />
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Actions actions={actions} />
      <Tokens sessions={sessions} />
    </div>
    <SessionComparison sessions={sessions} />
  </>;
}
