'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { contextKinds, contextLevels, contextThresholds as limits, type BootstrapUsage, type ContextUsage, type ContextWarning } from '@/lib/context-usage-contract';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { share } from './chart-data';
import { count, link, panel, quiet } from './display';

// Keep the forest selection intact when the owner changes the reporting window.
export const ContextUsageWindow = createContext({ days: 30, refresh: 0 });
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
    <p className="font-medium">L1 history returned in {count(data.history)} of {requests(data.requests)}</p>
    {data.last_history_at && <p className={quiet}>Last history response <time dateTime={data.last_history_at}>
      {new Date(data.last_history_at).toLocaleString()}</time></p>}
    <p className={quiet}>Rules only · {count(data.rules_only)} · Unchanged · {count(data.unchanged)}</p>
    <p className="mt-1"><strong>{bytes(saved)} avoided</strong> ({share(saved, data.full_bytes)})</p>
    <p className={quiet}>{bytes(data.bytes)} returned · {bytes(data.full_bytes)} with full history and Rules each time</p>
    <p className={quiet}>Saved by skipping history {bytes(data.history_saved_bytes)} · Rules {bytes(data.rules_saved_bytes)}</p>
  </div>;
}

function Metrics({ value }: { value: ContextUsage }) {
  if (value.status === 'unmeasured') return <p className={quiet}>
    <strong>Unmeasured</strong> · No context requests were recorded in this window.
  </p>;
  const warned = value.status === 'warning';
  return <>
    <p className="font-medium">{requests(value.requests)} · {bytes(value.bytes)}</p>
    <p className={quiet}>Uncompressed server responses. Client receipt and model use are unconfirmed.</p>
    {value.legacy_requests > 0 && <p className={quiet}>
      Partial coverage · Older versions recorded only traffic for {requests(value.legacy_requests)}.
    </p>}
    <HomeContext data={value.l1} />
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      <span>Other tasks <strong>{share(value.other_task_bytes, value.bytes) ?? 'Unmeasured'}</strong></span>
      <span>Other sessions <strong>{share(value.other_session_bytes, value.bytes) ?? 'Unmeasured'}</strong></span>
    </div>
    {value.content_reads ? <p>Direct history · {requests(value.content_reads)} with text · {bytes(value.content_bytes)} total ·{' '}
      {bytes(value.external_content_bytes)} from other tasks or sessions ({share(value.external_content_bytes, value.content_bytes)})</p>
      : <p className={quiet}>Direct history text · Unmeasured</p>}
    {warned && <div role="status" className="rounded-md bg-amber-50 p-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
      <p className="flex items-start gap-1.5 font-semibold"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
        Possible drift in {count(value.warning_sessions)} of {count(value.content_sessions)} {value.content_sessions === 1 ? 'session' : 'sessions'} with direct history text
      </p>
      <ul className="my-1 list-disc space-y-1 pl-5">
        {value.reasons.map(reason => <li key={reason}>{explanations[reason]}</li>)}
      </ul>
      <p>Review whether these sources helped. Each signal is evaluated per session. Access is unchanged.</p>
    </div>}
    <details>
      <summary className="w-fit cursor-pointer py-2 font-medium text-sky-800 hover:underline dark:text-sky-300">Context breakdown</summary>
      <div className="space-y-3 pb-1">
        <p>{count(value.home_sessions)} measured {value.home_sessions === 1 ? 'session' : 'sessions'} · {count(value.other_tasks)} distinct other tasks ({bytes(value.other_task_bytes)}) · {count(value.other_sessions)} distinct other sessions ({bytes(value.other_session_bytes)})</p>
        <p className={quiet}>Task and session shares include discovery and can overlap. Drift uses UTF-8 bytes of descriptions and
          messages returned by direct task and transcript requests. It counts each external passage once per response and excludes
          titles, empty previews and refreshes. A warning cannot establish whether a response helped or hurt the result.</p>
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

function UsageReport({ scope, path, days }: { scope: string; path: string; days: number }) {
  const [value, setValue] = useState<ContextUsage | 'error' | 'off' | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    let current = true;
    const auth = uiAuthHeaders();
    async function read() {
      if (!auth['X-PCP-CSRF'] || auth.Authorization) return setValue('off');
      const response = await fetch(path, { headers: auth, cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (!current) return;
      if (response.status === 401 || response.status === 403) {
        refreshComponentSettings();
        return setValue('off');
      }
      // The timeline can include linked or locked sessions outside the
      // owner's personal context scope. Never prompt a retry for these.
      if (response.status === 404 && scope) return setValue('off');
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
      setValue(data);
    }
    void read().catch(() => { if (current) setValue('error'); })
      .finally(() => window.clearTimeout(timer));
    return () => { current = false; controller.abort(); window.clearTimeout(timer); };
  }, [path, days, retry, scope]);

  if (value === 'off') return null;
  const name = scope ? scope + ' context usage' : 'Context usage overview';
  return <section aria-label={name} aria-busy={!value}
    className={`${scope ? 'mt-3 border-t border-slate-200 pt-2 dark:border-slate-700' : panel + ' p-4'} min-w-0 space-y-1 text-xs leading-5 tabular-nums [overflow-wrap:anywhere]`}>
    <div className="flex flex-wrap items-center gap-x-2">
      <strong className="text-sm">Context usage</strong>
      <span className={quiet}>{scope || 'All sessions'} · Last {days} days</span>
    </div>
    {value === 'error'
      ? <p role="alert">Context measurements are unavailable. <button type="button" className={link}
          onClick={() => { setValue(null); setRetry(n => n + 1); }}>Retry</button></p>
      : value ? <Metrics value={value} /> : <p className={quiet}>Loading context usage…</p>}
  </section>;
}

export function ContextUsagePanel({ sessionId, taskId }: Scope) {
  const { days, refresh } = useContext(ContextUsageWindow);
  const params = new URLSearchParams({ days: String(days) });
  if (taskId) params.set('task_id', taskId);
  if (sessionId) params.set('session_id', sessionId);
  const path = '/api/v1/stats/context-usage?' + params;
  return <UsageReport key={path + ':' + refresh} path={path} scope={sessionId ? 'Session' : taskId ? 'Task' : ''} days={days} />;
}
