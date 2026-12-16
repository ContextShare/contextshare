'use client';

import Link from 'next/link';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import {
  contextKinds, contextLevels, contextThresholds as limits, warningPageSize,
  type BootstrapUsage, type ContextUsage, type ContextWarning, type ContextWarningRow,
} from '@/lib/context-usage-contract';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { share } from './chart-data';
import { control, count, link, panel, quiet } from './display';
import { timelinePath } from './query';

// Keep the forest selection intact when the owner changes the reporting window.
type ReportWindow = { days: number; refresh: number; taskId?: string | null };
export const ContextUsageWindow = createContext<ReportWindow>({ days: 30, refresh: 0 });
type Scope = { sessionId?: string; taskId?: never } | { taskId: string; sessionId?: never };

const explanations: Record<ContextWarning, string> = {
  breadth: `PCP returned text from at least ${limits.otherTasks} other tasks or ${limits.otherSessions} other sessions.`,
  volume: `External history contributed at least ${limits.otherTaskBytes / 1024} KiB.`,
  share: `At least ${limits.sharePercent}% of the requested history text came from elsewhere in a session with at least ${limits.shareMinimumBytes / 1024} KiB of text.`,
};
const levels = { L1: 'L1 · Home', L2: 'L2 · Nearby tasks and bridges', L3: 'L3 · Tree and shared projects', direct: 'Direct · Known ID' };
const kinds = { L1: 'Home context and refreshes', list: 'List', detail: 'Detail', history: 'History', search: 'Search' };
const bytes = (value: number) => count(value) + (value === 1 ? ' byte' : ' bytes');
const requests = (value: number) => count(value) + (value === 1 ? ' request' : ' requests');

function Breakdown({ label, rows, total }: {
  label: string; rows: Array<{ name: string; requests: number; bytes: number }>; total: number;
}) {
  return <div role="group" aria-label={label}>
    <p className="mb-2 font-medium">{label}</p>
    <dl className="space-y-2">
      {rows.map(row => <div key={row.name}>
        <dt>{row.name}</dt>
        <dd className={quiet}>
          {requests(row.requests)} · {bytes(row.bytes)}
          <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
            <span className="block h-full rounded-full bg-sky-600 dark:bg-sky-400"
              style={{ width: (total ? 100 * row.bytes / total : 0) + '%' }} />
          </span>
        </dd>
      </div>)}
    </dl>
  </div>;
}

function HomeContext({ data }: { data: BootstrapUsage | null }) {
  if (!data) return <p className={quiet}>L1 history and savings · Unmeasured</p>;
  const saved = data.history_saved_bytes + data.rules_saved_bytes;
  return <div role="group" aria-label="Home context" className="rounded-md bg-sky-50 px-3 py-2 dark:bg-sky-950/40">
    <p className="font-medium">L1 home context returned in {count(data.history)} of {requests(data.requests)}</p>
    {data.last_history_at && <p className={quiet}>Last home context response <time dateTime={data.last_history_at}>
      {new Date(data.last_history_at).toLocaleString()}</time></p>}
    <p className={quiet}>Rules only · {count(data.rules_only)} · Unchanged · {count(data.unchanged)}</p>
    <p className="mt-1"><strong>{bytes(saved)} avoided</strong> ({share(saved, data.full_bytes)})</p>
    <p className={quiet}>{bytes(data.bytes)} returned · {bytes(data.full_bytes)} with the full L1 page and Rules each time</p>
    <p className={quiet}>Saved by skipping history {bytes(data.history_saved_bytes)} · Rules {bytes(data.rules_saved_bytes)}</p>
  </div>;
}

function Evidence({ row }: { row: ContextWarningRow }) {
  const reasons = [];
  if (row.reasons.includes('breadth')) {
    if (row.read_tasks >= limits.otherTasks) reasons.push('task count');
    if (row.read_sessions >= limits.otherSessions) reasons.push('session count');
  }
  if (row.reasons.includes('volume')) reasons.push('external volume');
  if (row.reasons.includes('share')) reasons.push('external share');
  return <>
    <p className="font-medium">Triggered by {reasons.join(' · ')}</p>
    <p>{count(row.read_tasks)} other {row.read_tasks===1?'task':'tasks'} · {count(row.read_sessions)} other {row.read_sessions===1?'session':'sessions'}</p>
    <p>{bytes(row.external_content_bytes)} external ({share(row.external_content_bytes, row.content_bytes)}) of {bytes(row.content_bytes)} direct text</p>
    <p className={quiet}>Last external read <time dateTime={row.last_external_at}>{new Date(row.last_external_at).toLocaleString()}</time></p>
  </>;
}

type Pages = {value: ContextUsage; single: boolean; taskId?: string; pending: boolean; change: (page: number) => void};
function FlaggedSessions({ value, single, taskId, pending, change }: Pages) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { warning_page: data, warning_sessions: total } = value;
  const previous = useRef(data?.page);
  useEffect(() => {
    if (previous.current === data?.page) return;
    previous.current = data?.page;
    heading.current?.focus({preventScroll:true});
    heading.current?.scrollIntoView({block:'nearest'});
  }, [data?.page]);
  if (!data?.items.length) return null;
  if (single) return <div className="py-1"><Evidence row={data.items[0]} /></div>;
  const start = (data.page - 1) * warningPageSize;
  return <div role="group" aria-label="Flagged sessions" aria-busy={pending} className="pt-2">
    <h4 ref={heading} tabIndex={-1} className="scroll-mt-24 font-semibold">
      Flagged sessions · {count(start+1)}–{count(start+data.items.length)} of {count(total)}
    </h4>
    <ul className="divide-y divide-slate-200 dark:divide-slate-700">
      {data.items.map(row => <li key={row.session_id} className="min-w-0 pb-2">
        <Link href={timelinePath(row.session_id, value.days, taskId)} prefetch={false}
          className={link+' w-full flex-wrap justify-between gap-x-2 gap-y-0 py-1 text-left'}>
          <bdi className="min-w-0 max-w-full">{row.title || row.session_id}</bdi>
          <span className="text-xs">Full timeline →</span>
        </Link>
        <Evidence row={row} />
      </li>)}
    </ul>
    {total>warningPageSize && <nav aria-label="Flagged session pages" className="flex flex-wrap items-center justify-between gap-2 py-1">
      <button type="button" disabled={pending || data.page===1} className={control}
        onClick={() => change(data.page-1)}>Previous</button>
      <button type="button" disabled={pending || start+data.items.length>=total} className={control}
        onClick={() => change(data.page+1)}>Next</button>
    </nav>}
  </div>;
}

function Metrics(props: Pages) {
  const { value } = props;
  if (value.status === 'unmeasured') return <p className={quiet}>
    Drift · <strong>Unmeasured</strong> · No context requests were recorded in this window.
  </p>;
  const warned = value.status === 'warning';
  return <>
    <p className="font-medium">{requests(value.requests)} · {bytes(value.bytes)}</p>
    <p className={quiet}>Uncompressed server responses. Client receipt and model use are unconfirmed.</p>
    {value.legacy_requests > 0 && value.legacy_requests < value.requests && <p className={quiet}>
      Partial coverage · Older versions recorded only traffic for {requests(value.legacy_requests)}.
    </p>}
    <HomeContext data={value.l1} />
    {value.bytes ? <div className="flex flex-wrap gap-x-4 gap-y-1">
      <span className={quiet}>Share of response bytes</span>
      <span>Other tasks <strong>{share(value.other_task_bytes, value.bytes)}</strong></span>
      <span>Other sessions <strong>{share(value.other_session_bytes, value.bytes)}</strong></span>
    </div> : <p className={quiet}>No response body to apportion.</p>}
    {value.content_reads > 0 && <p>Direct history · {requests(value.content_reads)} with text · {bytes(value.content_bytes)} total ·{' '}
      {bytes(value.external_content_bytes)} from other tasks or sessions ({share(value.external_content_bytes, value.content_bytes)})</p>}
    {value.content_sessions ? <>
      {!props.single && <p className={quiet}>Drift evaluated in {count(value.content_sessions)} of {count(value.home_sessions)}{' '}
        {value.home_sessions === 1 ? 'session' : 'sessions'} with recorded requests.</p>}
      {!warned && <p className="font-medium">No drift threshold reached for the measured text.</p>}
    </> : <p className={quiet}>Drift · <strong>Unmeasured</strong> · {value.legacy_requests === value.requests
      ? 'Older records contain traffic counts only.' : 'No direct history text was measured.'}</p>}
    {warned && <div role="status" className="rounded-md bg-amber-50 p-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
      <p className="flex items-start gap-1.5 font-semibold"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
        Possible drift in {count(value.warning_sessions)} of {count(value.content_sessions)} {value.content_sessions === 1 ? 'session' : 'sessions'} with direct history text
      </p>
      <ul className="my-1 list-disc space-y-1 pl-5">
        {value.reasons.map(reason => <li key={reason}>{explanations[reason]}</li>)}
      </ul>
      <p>Each signal is evaluated per session. One task preview can include text from several sessions. Access is unchanged.</p>
    </div>}
    {warned && <FlaggedSessions {...props} />}
    <details>
      <summary className="w-fit cursor-pointer py-2 font-medium text-sky-800 hover:underline dark:text-sky-300">Context breakdown</summary>
      <div className="space-y-3 pb-1">
        <p>{count(value.home_sessions)} measured {value.home_sessions === 1 ? 'session' : 'sessions'} · {count(value.other_tasks)} distinct other tasks ({bytes(value.other_task_bytes)}) · {count(value.other_sessions)} distinct other sessions ({bytes(value.other_session_bytes)})</p>
        <p className={quiet}>L1 home context can consist of just a task brief and session list. Task and session shares include
          discovery and can overlap. Drift uses UTF-8 bytes of descriptions and
          user, assistant and correction messages returned by direct task and transcript requests. It counts each external passage
          once per response. Search results and refreshes count toward traffic only. Older transcript counts may include tool
          output and system messages. New measurements exclude both from drift.
          A warning cannot establish whether a response helped or hurt the result.</p>
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
          <Breakdown label="Retrieval level" total={value.bytes} rows={contextLevels.map(level => ({
            name: levels[level], requests: 0, bytes: 0, ...value.by_level.find(item => item.level === level),
          }))} />
          <Breakdown label="Operation" total={value.bytes} rows={contextKinds.map(kind => ({
            name: kinds[kind], requests: 0, bytes: 0, ...value.by_kind.find(item => item.kind === kind),
          }))} />
        </div>
      </div>
    </details>
  </>;
}

function AllTaskContext({ sessionId, days }: { sessionId: string; days: number }) {
  return <Link className="underline" prefetch={false} scroll={false}
    href={timelinePath(sessionId,days)}>Show context for all tasks</Link>;
}

function UsageReport({ sessionId, taskId, path, days }: { sessionId?: string; taskId?: string; path: string; days: number }) {
  const scope = sessionId ? 'Session' : taskId ? 'Task' : '';
  const [value, setValue] = useState<ContextUsage | 'error' | 'off' | 'unavailable' | null>(null);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(1);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    let current = true;
    const auth = uiAuthHeaders();
    async function read() {
      if (!auth['X-PCP-CSRF'] || auth.Authorization) return setValue('off');
      const response = await fetch(path+'&warning_page='+page, { headers: auth, cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (!current) return;
      if (response.status === 401 || response.status === 403) {
        refreshComponentSettings();
        return setValue('off');
      }
      // The timeline can include linked or locked sessions outside the
      // owner's personal context scope. Never prompt a retry for these.
      if (response.status === 404 && scope) return setValue(sessionId && taskId ? 'unavailable' : 'off');
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!current) return;
      const next = uiAuthHeaders();
      if (data?.disabled || next.Authorization || next['X-PCP-CSRF'] !== auth['X-PCP-CSRF']) {
        refreshComponentSettings();
        return setValue('off');
      }
      if (data?.days !== days || !['warning', 'measured', 'unmeasured'].includes(data.status) ||
          !Array.isArray(data.reasons) || !Array.isArray(data.by_level) || !Array.isArray(data.by_kind)) throw Error();
      if (data.warning_page?.page !== page || !Array.isArray(data.warning_page.items) ||
          data.warning_page.items.length > warningPageSize) throw Error();
      // Recompute if a session was archived, locked or removed between pages.
      if (page>1 && !data.warning_page.items.length) {
        setValue(null);
        return setPage(1);
      }
      setValue(data);
    }
    void read().catch(() => { if (current) setValue('error'); })
      .finally(() => window.clearTimeout(timer));
    return () => { current = false; controller.abort(); window.clearTimeout(timer); };
  }, [path, days, retry, scope, page, sessionId, taskId]);

  if (value === 'off') return null;
  if (value === 'unavailable') return <p role="status" className="py-2 text-xs">
    Context for this task and session is unavailable.{' '}
    {sessionId && <AllTaskContext sessionId={sessionId} days={days} />}
  </p>;
  const name = scope ? scope + ' context usage' : 'Context usage overview';
  return <section aria-label={name} aria-busy={!value}
    className={`${scope ? 'mt-3 border-t border-slate-200 pt-2 dark:border-slate-700' : panel + ' p-4'} min-w-0 space-y-1 text-xs leading-5 tabular-nums [overflow-wrap:anywhere]`}>
    <div className="flex flex-wrap items-center gap-x-2">
      <strong className="text-sm">Context usage</strong>
      <span className={quiet}>{scope || 'All sessions'} · Last {days} days</span>
    </div>
    {value && value !== 'error' && <p className={quiet}>
      {sessionId && taskId ? <>
        Only context requests made under <Link className="underline" prefetch={false}
          href={'/tasks/'+encodeURIComponent(taskId)}>{taskId}</Link>. The timeline covers the whole session.{' '}
        <AllTaskContext sessionId={sessionId} days={days} />
      </> : taskId ? 'Requests count under this task even if the session later moved. Subtasks are excluded.'
        : sessionId ? 'Includes requests across all task assignments.'
        : 'The window uses request dates, regardless of when each session last sent a message.'}
    </p>}
    {value === 'error'
      ? <p role="alert">Context measurements are unavailable. <button type="button" className={link}
          onClick={() => { setValue(null); setRetry(n => n + 1); }}>Retry</button></p>
      : value ? <Metrics value={value} single={scope==='Session'} taskId={taskId} pending={value.warning_page?.page!==page} change={setPage} />
        : <p className={quiet}>Loading context usage…</p>}
  </section>;
}

export function ContextUsagePanel({ sessionId, taskId: selectedTask }: Scope) {
  const { days, refresh, taskId: linkedTask } = useContext(ContextUsageWindow);
  const taskId = sessionId ? linkedTask : selectedTask;
  if (sessionId && taskId === null) return <p role="alert" className="py-2 text-xs">
    Invalid task filter. <AllTaskContext sessionId={sessionId} days={days} />
  </p>;
  const params = new URLSearchParams({ days: String(days) });
  if (taskId) params.set('task_id', taskId);
  if (sessionId) params.set('session_id', sessionId);
  const path = '/api/v1/stats/context-usage?' + params;
  return <UsageReport key={path + ':' + refresh} path={path} sessionId={sessionId} taskId={taskId ?? undefined} days={days} />;
}
