import { useState } from 'react';
import type { EfficiencyMetrics, EfficiencyReport, StatsOverview } from '@/lib/stats-overview';
import { projectLabels } from './chart-data';
import { control, count, field, panel, quiet } from './display';
import { estimateCost, figures, parseRate, type Rates } from './efficiency-data';

const section = 'border-t border-slate-200 px-3 dark:border-slate-800 sm:px-5';
const heading = 'cursor-pointer py-3 font-medium text-sky-800 dark:text-sky-200';
const note = 'text-xs leading-5 ' + quiet;
const blank: Rates = { fresh: '', cached: '', output: '' };
const prices = { fresh: 'Uncached input', cached: 'Cached input', output: 'Output' };
const sessions = (n: number) => count(n) + (n === 1 ? ' session' : ' sessions');

function Calculator({ metrics }: { metrics: EfficiencyMetrics }) {
  const [rates, setRates] = useState(blank);
  const { complete, usage_events } = metrics;
  const cost = estimateCost(metrics, rates);
  const invalid = Object.values(rates).some(value => value !== '' && parseRate(value) === null);
  return <details className={section}>
    <summary className={heading}>What-if calculator</summary>
    <div className="space-y-3 pb-4">
      <p className="text-sm">
        {count(complete.count)} of {count(usage_events)} usage {usage_events === 1 ? 'event' : 'events'} with all three counts across all projects.
        {' '}{count(usage_events - complete.count)} excluded. Reasoning is already included in output.
      </p>
      {!complete.count ? <p className={note}>No estimate is available without a complete usage event.</p> : <>
        <fieldset className="min-w-0">
          <legend className="font-medium">Rates per million tokens</legend>
          <p className={note}>Use the same currency for all rates. These values stay in this tab’s memory.</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            {(['fresh', 'cached', 'output'] as const).map(key => <label key={key} className="min-w-0">
              <span className="block font-medium">{prices[key]}</span>
              <span className={'block ' + note}>{count(complete[key])} tokens</span>
              <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
                aria-label={prices[key] + ' rate'} value={rates[key]}
                aria-invalid={rates[key] !== '' && parseRate(rates[key]) === null}
                onChange={event => setRates({ ...rates, [key]: event.target.value })}
                className={field + ' mt-1 w-full tabular-nums'} />
            </label>)}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <output aria-label="Estimated cost" aria-live="polite" className="min-w-0 tabular-nums">
            {cost !== null ? <>
              <strong>Estimate · {cost.toLocaleString(undefined, { maximumSignificantDigits: 8 })}</strong> in your currency
              <span className={'block ' + note}>Only the complete events above are priced. Actual charges may differ.</span>
            </> : invalid ? 'Use nonnegative numbers with a decimal point if needed.' :
              Object.values(rates).every(Boolean) ? 'The estimate is outside the supported range.' :
                'Enter all three rates to estimate cost.'}
          </output>
          <button type="button" className={control} onClick={() => setRates(blank)}>Clear rates</button>
        </div>
      </>}
    </div>
  </details>;
}

function Reading({ item }: { item: ReturnType<typeof figures>[number] }) {
  return <>
    <span className="block text-lg font-semibold tracking-tight tabular-nums sm:text-xl">{item.value}</span>
    <span className="block text-xs leading-5">{item.detail}</span>
    <span className={'block ' + note}>{item.sample}
      {item.n > 0 && item.n < 20 && <span className="font-medium text-amber-800 dark:text-amber-300"> · Sparse</span>}
    </span>
  </>;
}

function Compare({ projects, days }: { projects: EfficiencyReport['projects']; days: number }) {
  const [selection, setSelection] = useState<string | null>();
  const label = projectLabels(projects);
  const selected = projects.find(p => p.id === selection) ??
    projects.find(p => p.id !== null && p.earlier && p.recent) ?? projects.find(p => p.id !== null) ?? projects[0];
  if (!selected) return null;
  const earlier = selected.earlier && figures(selected.earlier);
  const recent = selected.recent && figures(selected.recent);
  return <details className={section}>
    <summary className={heading}>Compare similar work</summary>
    <div className="min-w-0 space-y-3 pb-4">
      <label className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
        Project
        <select className={field} aria-label="Project to compare" value={projects.indexOf(selected)}
          onChange={event => setSelection(projects[Number(event.target.value)].id)}>
          {projects.map((p, i) => <option value={i} key={i}>{label(p)}</option>)}
        </select>
      </label>
      <p className={note}>The {days}-day window is split in half by each session’s last activity.
        Each side includes whole sessions. Compare similar tasks and check sample sizes before interpreting totals.
        {selected.id === null && ' Unassigned sessions can include unrelated projects.'}</p>
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-2 text-sm font-medium dark:bg-slate-800 sm:pl-[33.333%]">
        <span>Earlier · {sessions(selected.earlier?.sessions ?? 0)}</span>
        <span>Recent · {sessions(selected.recent?.sessions ?? 0)}</span>
      </div>
      {earlier && recent ? <dl aria-label="Project comparison" className="divide-y divide-slate-200 dark:divide-slate-800">
        {earlier.map((left, i) => <div key={left.label} className="grid grid-cols-2 gap-2 py-2 sm:grid-cols-3">
          <dt className="col-span-2 font-medium sm:col-span-1">{left.label}</dt>
          <dd><span className="sr-only">Earlier </span><Reading item={left} /></dd>
          <dd><span className="sr-only">Recent </span><Reading item={recent[i]} /></dd>
        </div>)}
      </dl> : <p role="status" className={note}>This project needs sessions in both halves for a comparison.</p>}
    </div>
  </details>;
}

export function Efficiency({ report, days }: { report: EfficiencyReport; days: StatsOverview['days'] }) {
  return <section aria-label="Efficiency" className={panel + ' text-sm [overflow-wrap:anywhere]'}>
    <div className="px-3 py-4 sm:px-5">
      <h2 className="text-base font-semibold">Efficiency</h2>
      <p className={'mt-1 ' + note}>All projects · {sessions(report.overall.sessions)}.
        Waiting measures recorded delays. These records cannot establish time saved.</p>
      <dl className="mt-3 grid gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {figures(report.overall).map(item => <div key={item.label}
          className="min-w-0 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950/50">
          <dt className="font-medium">{item.label}</dt>
          <dd><Reading item={item} /></dd>
        </div>)}
      </dl>
      <p className={'mt-3 ' + note}>The median is the middle value. The 95th percentile (p95) shows the slower end.
        First-token timings require their own records. Sparse marks fewer than 20 samples. Missing records stay unmeasured.</p>
    </div>
    <Compare projects={report.projects} days={days} />
    <Calculator metrics={report.overall} />
  </section>;
}
