'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, FileText, RotateCcw } from 'lucide-react';
import { SiteNav } from '@/components/site-nav';
import { Help } from '@/components/rules/help';
import { RulesWorkspace } from '@/components/rules/workspace';
import { breakGlassToken, csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings, useComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';
import { maxSampleBytes, samplePaths, sampleRules, type SamplePath } from '@/lib/rules/example';
import type { RuleNode, RulePreview } from '@/lib/rules/index.mjs';

const card = 'min-w-0 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900 sm:p-5';
const muted = 'text-sm text-slate-600 dark:text-slate-300';
const action = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-500 dark:border-slate-600 dark:hover:bg-slate-800';
const initialPaths: SamplePath[] = ['src/ui/Cart.tsx', 'docs/checkout.md'];
const initialBudget = '256';

function explain(node: RuleNode, report: RulePreview) {
  const match = report.matched.find(rule => rule.id === node.id);
  if (match) return {
    state: report.ready ? 'Included' : 'Matched',
    tone: 'text-emerald-700 dark:text-emerald-300',
    reason: match.reason === 'shared' ? 'Shared default for all projects.'
      : match.reason === 'project' ? 'Default for the checkout project.'
      : match.path + ' matches ' + node.paths?.join(' or ') + '.',
  };
  const skip = report.skipped.find(rule => rule.id === node.id);
  if (skip) return {
    state: 'Skipped', tone: 'text-slate-500 dark:text-slate-400',
    reason: skip.reason === 'budget' ? 'This optional instruction exceeds the space left after reserving required instructions.'
      : skip.reason === 'parent-unmatched' ? 'Its parent rule did not match.'
      : skip.reason === 'overridden' ? 'A reviewed override selected another rule.'
      : 'No selected file matches ' + node.paths?.join(' or ') + '.',
  };
  return {
    state: 'Unresolved', tone: 'text-amber-800 dark:text-amber-300',
    reason: 'The changed files must be known to check ' + node.paths?.join(' or ') + '.',
  };
}

function Result({ report }: { report: RulePreview }) {
  const { maxBytes } = report.manifest.input;
  const blocked = !report.ready;
  const Icon = blocked ? AlertTriangle : CheckCircle2;
  return <div className="min-w-0 space-y-4">
    <section aria-label="Preview result" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Icon size={18} aria-hidden className={blocked ? 'text-amber-600' : 'text-emerald-600'} />
          <span role="status">{blocked ? 'Preview blocked' : 'Preview ready'}</span>
        </h2>
        <p className="text-sm tabular-nums">
          {report.ready ? report.bytes + ' of ' + maxBytes + ' bytes' : report.requiredBytes + ' required bytes'}
        </p>
      </div>
      {report.ready ? <>
        <div className="my-3 h-1.5 overflow-hidden rounded bg-slate-200 dark:bg-slate-700" aria-hidden>
          <div className="h-full bg-sky-600 dark:bg-sky-400" style={{ width: 100 * report.bytes / Math.max(1, maxBytes) + '%' }} />
        </div>
        <p className={muted}>{report.requiredBytes} required bytes. The total includes blank lines between instructions.</p>
        <pre aria-label="Combined instructions" className="mt-4 whitespace-pre-wrap break-words rounded-md bg-slate-100 p-4 font-mono text-sm leading-6 dark:bg-slate-950">{report.text}</pre>
      </> : <div className="mt-3 space-y-2 text-sm text-amber-900 dark:text-amber-200">
        {report.requiredBytes > maxBytes && <p>Increase the budget by {report.requiredBytes - maxBytes} bytes to fit the required instructions.</p>}
        {report.unresolved.some(row => row.reason === 'unknown-paths') && <p>Clear “Paths unknown” to evaluate the file conditions.</p>}
        <p>No combined instructions are available until all required checks pass.</p>
      </div>}
    </section>
    <section aria-labelledby="rule-decisions" className={card}>
      <h2 id="rule-decisions" className="font-semibold">Rule selection</h2>
      <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
        {sampleRules.map(node => {
          const item = explain(node, report);
          return <li key={node.id} className="py-3 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <FileText size={15} aria-hidden />
                <code className="break-words font-semibold">{node.source}</code>
                <span className="text-xs text-slate-500 dark:text-slate-400">v{node.revision} · {node.mandatory ? 'Required' : 'Optional'}</span>
              </div>
              <span className={'font-medium ' + item.tone}>{item.state}</span>
            </div>
            <p className={'mt-1 break-words ' + muted}>{item.reason}</p>
          </li>;
        })}
      </ul>
    </section>
  </div>;
}

type ResponseState = { body: string; report?: RulePreview };

function Example() {
  const router = useRouter();
  const [paths, setPaths] = useState<SamplePath[]>(initialPaths);
  const [unknown, setUnknown] = useState(false);
  const [budget, setBudget] = useState(initialBudget);
  const [result, setResult] = useState<ResponseState>();
  const [attempt, setAttempt] = useState(0);
  const valid = /^\d+$/.test(budget) && Number(budget) <= maxSampleBytes;
  const body = valid ? JSON.stringify({ paths: unknown ? null : paths, maxBytes: Number(budget) }) : '';

  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(async () => {
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const response = await fetch('/api/v1/rules/preview', {
          method: 'POST', body, cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() },
        });
        if (!active) return;
        if (response.status === 401) return router.replace('/login?next=/rules');
        if (response.status === 409 || response.status === 403) refreshComponentSettings();
        if (!response.ok) throw new Error();
        const report: RulePreview = await response.json();
        if (active) setResult({ body, report });
      } catch {
        if (active) setResult({ body });
      } finally { window.clearTimeout(timeout); }
    }, 180);
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [body, attempt, router]);

  function reset() {
    setPaths(initialPaths);
    setUnknown(false);
    setBudget(initialBudget);
  }

  return <div className="grid items-start gap-4 lg:grid-cols-[minmax(17rem,0.8fr)_minmax(0,1.45fr)]">
    <section aria-label="Example settings" className={card}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Checkout project</h2>
        <button type="button" onClick={reset} className={'inline-flex items-center gap-1.5 ' + action}>
          <RotateCcw size={14} aria-hidden />Reset example
        </button>
      </div>
      <fieldset>
        <legend className="mb-2 font-medium">Changed files</legend>
        <p className={muted}>Choose sample paths. No files are read or uploaded. Clear all paths to try an empty change set.</p>
        <div className="my-2">
          {samplePaths.map(path => <label key={path} className="flex min-h-10 items-center gap-3 text-sm">
            <input type="checkbox" checked={paths.includes(path)} disabled={unknown} className="h-4 w-4 shrink-0 accent-sky-600"
              onChange={event => setPaths(event.currentTarget.checked ? [...paths, path] : paths.filter(value => value !== path))} />
            <code className="break-all">{path}</code>
          </label>)}
          <label className="flex min-h-10 items-center gap-3 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-sky-600" checked={unknown}
              title="Try a blocked preview while the list of changed files is unknown"
              onChange={event => setUnknown(event.currentTarget.checked)} />Paths unknown
          </label>
        </div>
      </fieldset>
      <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="rule-budget" className="font-medium">Byte budget</label>
          <input id="rule-budget" type="number" min={0} max={maxSampleBytes} step={1} value={budget}
            aria-invalid={!valid} aria-describedby="budget-help" onChange={event => setBudget(event.currentTarget.value)}
            className="w-24 rounded-md border border-slate-300 bg-transparent px-2 py-1.5 tabular-nums dark:border-slate-600" />
        </div>
        <input type="range" min={0} max={maxSampleBytes} step={1} value={valid ? Number(budget) : 0}
          aria-label="Adjust byte budget" onChange={event => setBudget(event.currentTarget.value)}
          className="my-3 w-full accent-sky-600" />
        <p id="budget-help" className={muted}>Choose 0–{maxSampleBytes} UTF-8 bytes. Required instructions get space first.</p>
      </div>
    </section>
    {!valid ? <p role="alert" className={card}>Enter a whole number between 0 and {maxSampleBytes}.</p>
      : !result || result.body !== body ? <p className={card} role="status">Checking rules…</p>
      : result.report ? <Result report={result.report} />
      : <div className={card} role="alert">Preview unavailable.{' '}
        <button type="button" className={action} onClick={() => { setResult(undefined); setAttempt(value => value + 1); }}>Retry</button>
      </div>}
  </div>;
}

export default function RulesPage() {
  const router = useRouter();
  const enabled = useComponentEnabled('contextrules');
  const [showExample, setShowExample] = useState(false);
  const { settings, failed } = useComponentSettingsState();
  useEffect(() => {
    if (!csrfCookie() && !breakGlassToken()) router.replace('/login?next=/rules');
  }, [router, settings]);
  return <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
    <SiteNav />
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">Conditional Rules</h1>
      <p className={'mb-6 mt-2 max-w-2xl ' + muted}>
        Review project instructions, manage your additions and preview the complete prompt for a task.
      </p>
      {enabled ? <>
        {settings?.editable ? <RulesWorkspace /> : <p className={card}>Sign in with your personal account to view rules and task prompts.</p>}
        <section className="mt-9 border-t border-slate-200 pt-6 dark:border-slate-700" aria-labelledby="rules-sandbox">
          <div className="flex items-center gap-1">
            <h2 id="rules-sandbox">
              <button type="button" aria-expanded={showExample} aria-controls="rule-example" className={action}
                title="Explore a separate sample without changing a real prompt"
                onClick={() => setShowExample(value => !value)}>Path and budget example</button>
            </h2>
            <Help name="About the example">
              <p>Try sample paths to see how file conditions and a byte limit affect the result. The example reads no files and leaves your prompts unchanged.</p>
            </Help>
          </div>
          <div id="rule-example" hidden={!showExample}>
            {showExample && <>
              <p className={'mb-4 mt-3 max-w-2xl ' + muted}>Try sample checkout paths and a byte limit. This example is separate from your tasks and never changes a live prompt.</p>
              <Example />
            </>}
          </div>
        </section>
      </>
        : failed ? <div role="alert" className={card}>Component settings unavailable.{' '}
          <button type="button" className={action} onClick={refreshComponentSettings}>Retry</button>
        </div>
        : settings ? <p className={card}>Conditional Rules is disabled.{' '}
          <Link href="/settings#components" className="underline">View component settings</Link>
        </p>
        : <p role="status">Checking access…</p>}
    </div>
  </main>;
}
