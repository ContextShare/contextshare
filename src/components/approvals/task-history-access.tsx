'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { breakGlassToken, csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { TaskBridge, TaskBridgeList } from '@/lib/task-bridge-contract';
import { input, link, primary, quiet, secondary } from './controls';

type Task = TaskBridgeList['tasks'][number];
type Change =
  | { action: 'request'; id: string; reader_task_id: string; source_task_id: string }
  | { action: 'approve' | 'deny' | 'revoke'; id: string; revision: number };
const endpoint = '/api/v1/task-bridges';
const pageSize = 4;
const labels = { pending: 'Pending review', approved: 'Active', denied: 'Denied', revoked: 'Revoked', invalidated: 'Invalidated' };

function useHistoryAccess(refreshKey: number) {
  const [data, setData] = useState<TaskBridgeList | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const csrf = useRef('');
  const pending = useRef<AbortController | null>(null);

  // Never replay a decision against a new revision. Read back the current
  // owner view after a write, including a conflict in a second window.
  const load = useCallback(async (change?: Change) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => pending.current === controller;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const signIn = () => window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
      if (breakGlassToken()) {
        setData(null);
        setError('Sign in as the task owner to manage task bridges.');
        return;
      }
      if (!csrf.current) return signIn();
      const request = async (body?: Change) => {
        if (csrf.current !== csrfCookie() || breakGlassToken()) {
          window.location.reload();
          return;
        }
        const response = await fetch(endpoint, {
          method: body ? 'POST' : 'GET', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { ...uiAuthHeaders(), ...(body && { 'Content-Type': 'application/json' }) },
          body: body && JSON.stringify(body),
        });
        if (!current()) return;
        if (response.status === 401) return signIn();
        const value = await response.json();
        if (!current()) return;
        if (csrf.current !== csrfCookie() || breakGlassToken()) {
          window.location.reload();
          return;
        }
        if (!response.ok) {
          if (!body) throw Error();
          setError(response.status === 409
            ? 'This request changed. Review the latest status before deciding.'
            : value?.error || 'Unable to save the bridge. Check the current task permissions.');
        } else return value;
      };
      if (change) {
        const result = await request(change);
        if (!current()) return;
        if (result?.bridge) {
          const saved: TaskBridge = result.bridge;
          setNotice(saved.state === 'pending' ? 'Request sent to Approvals.'
            : saved.state === 'revoked' ? 'Bridge removed.' : 'Decision saved.');
        }
      }
      const next: TaskBridgeList | undefined = await request();
      if (!current()) return;
      if (!next || !Array.isArray(next.tasks) || !Array.isArray(next.bridges) || typeof next.enabled !== 'boolean') throw Error();
      setData(next);
    } catch {
      if (!current()) return;
      setData(null);
      setError('Unable to verify task bridges. Refresh to check the latest status.');
    } finally {
      window.clearTimeout(timer);
      if (current()) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    csrf.current = csrfCookie();
    const refresh = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      pending.current?.abort();
      pending.current = null;
    };
  }, [load]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  return { data, error, notice, busy, load };
}

function rootOf(task: Task, tasks: Map<string, Task>) {
  let current: Task | undefined = task;
  const seen = new Set<string>();
  while (current && seen.size < 32 && !seen.has(current.id)) {
    if (!current.parent_id) return current.id;
    seen.add(current.id);
    current = tasks.get(current.parent_id);
  }
}

function Direction({ reader, source }: { reader: Task; source: Task }) {
  return <dl className="grid min-w-0 gap-3 rounded-md bg-slate-50 p-3 dark:bg-slate-950 sm:grid-cols-2">
    {[reader, source].map((task, i) => <div key={task.id} className="min-w-0">
      <dt className={`text-xs ${quiet}`}>{i === 0 ? 'Reader task' : 'Source task'}</dt>
      <dd>
        <a href={'/tasks/' + encodeURIComponent(task.id)} dir="auto" className={link}>{task.title}</a>
        <code className={`block text-xs ${quiet}`}>{task.id}</code>
      </dd>
    </div>)}
  </dl>;
}

function RequestAccess({ reader, tasks, rows, busy, save }: {
  reader: Task; tasks: Map<string, Task>; rows: TaskBridge[]; busy: boolean; save: (change: Change) => void;
}) {
  const [query, setQuery] = useState('');
  const [sourceId, setSourceId] = useState('');
  const root = rootOf(reader, tasks);
  const linked = new Set(rows.filter(row => row.reader_task_id === reader.id).map(row => row.source_task_id));
  const options = Array.from(tasks.values()).filter(task => {
    const other = rootOf(task, tasks);
    return root && other && other !== root && !linked.has(task.id);
  });
  const visible = options.filter(task => (task.title + ' ' + task.id).toLowerCase().includes(query.trim().toLowerCase()));
  const source = visible.find(task => task.id === sourceId);
  if (!options.length) return <p className={quiet}>No other root has an available source task.</p>;
  return <div className="min-w-0 space-y-3">
    <label className="block space-y-1">
      <span>Find a task under another root</span>
      <input type="search" placeholder="Title or task ID" className={input} value={query} maxLength={200}
        disabled={busy} onChange={event => { setQuery(event.target.value); setSourceId(''); }} />
    </label>
    <label className="block min-w-0 space-y-1">
      <span>Source task</span>
      <select className={`${input} min-w-0 max-w-full`} disabled={busy || !visible.length} value={source?.id ?? ''}
        onChange={event => setSourceId(event.target.value)}>
        <option value="">{visible.length ? 'Choose a source task' : 'No matches'}</option>
        {visible.map(task => <option key={task.id} value={task.id}>{task.title} · {task.id}</option>)}
      </select>
    </label>
    {source && <Direction reader={reader} source={source} />}
    <button type="button" className={primary} disabled={!source || busy}
      onClick={() => {
        if (!source) return;
        save({ action: 'request', id: crypto.randomUUID(), reader_task_id: reader.id, source_task_id: source.id });
        setSourceId('');
      }}>Request task bridge</button>
  </div>;
}

// A bridge is reviewed on its own URL. It is never an ApprovalItem and
// never enters the question inbox, preview or batch submission.
export function TaskHistoryAccess({ taskId, bridgeId, manageOnly = false, refreshKey = 0 }: {
  taskId?: string; bridgeId?: string; manageOnly?: boolean; refreshKey?: number;
}) {
  const { data, error, notice, busy, load } = useHistoryAccess(refreshKey);
  const [expanded, setExpanded] = useState(!!bridgeId);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('');
  const panel = useId();
  const tasks = new Map(data?.tasks.map(task => [task.id, task] as const));
  const reader = taskId ? tasks.get(taskId) : undefined;
  const enabled = !!data?.enabled && !manageOnly;
  const rows = data?.bridges.filter(row => bridgeId ? row.id === bridgeId
    : (row.state === 'pending' || row.state === 'approved') &&
      (!taskId || taskId === row.reader_task_id || taskId === row.source_task_id)) ?? [];
  const pending = rows.filter(row => row.state === 'pending').length;
  const long = rows.length > pageSize;
  const query = long ? filter.trim().toLowerCase() : '';
  const found = query ? rows.filter(row => [row.reader_task_id, row.source_task_id]
    .some(id => (id + ' ' + tasks.get(id)?.title).toLowerCase().includes(query))) : rows;
  const pages = Math.max(1, Math.ceil(found.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = found.slice(current * pageSize, (current + 1) * pageSize);
  const saveRequest = (change: Change) => {
    setPage(0);
    setFilter('');
    void load(change);
  };
  if (!bridgeId && !error && !notice && !rows.length && !reader) return null;
  return <section aria-label="Task bridges" className="mt-3 min-w-0 rounded-lg border border-slate-200 bg-white text-sm [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900">
    {!bridgeId && <button type="button" aria-controls={panel} aria-expanded={expanded}
      className="flex min-h-11 w-full flex-wrap items-center gap-2 px-3 py-2 text-left font-medium"
      onClick={() => setExpanded(open => !open)}>
      <ShieldCheck size={16} aria-hidden /> Task bridges
      {!!pending && <span className="rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">{pending} pending</span>}
      {rows.length > pending && <span className={`text-xs ${quiet}`}>{rows.length - pending} {enabled ? 'active' : 'paused'}</span>}
      <ChevronDown size={16} aria-hidden className={`ml-auto ${expanded ? 'rotate-180' : ''}`} />
    </button>}
    {error && <p role="alert" className="px-3 py-2 text-amber-900 dark:text-amber-200">{error}</p>}
    <div id={panel} hidden={!expanded} className="min-w-0 space-y-3 p-3">
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p role="status">Loading task bridges…</p>}
      <button type="button" className={`${link} min-h-10`} disabled={busy} onClick={() => void load()}>Refresh task bridges</button>
      {data && expanded && <>
        {bridgeId && !rows.length && <p role="status">This bridge request is no longer available.</p>}
        {!enabled && <p>Approvals is off. L2 shortcuts are paused. You can still withdraw requests and revoke bridges.</p>}
        <p>A task bridge adds a one-way shortcut to the source in the reader’s L2 list. It shows the task ID, title,
          relationship and eligible session count. Each bridge needs an individual decision in Approvals.</p>
        <p className={quiet}>Revoking a bridge removes the L2 shortcut. Authorized devices can still discover tasks through
          shared projects in L3 or read eligible history you own using a known task ID. Source rules stay separate.</p>
        {reader && enabled && <RequestAccess reader={reader} tasks={tasks} rows={rows} busy={busy} save={saveRequest} />}
        {long && <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
          <input type="search" aria-label="Filter task bridges" className={input} placeholder="Reader or source" maxLength={200}
            value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className={secondary} disabled={!current} onClick={() => setPage(current - 1)}>Previous</button>
            <span role="status" className={quiet}>{found.length ? `Page ${current + 1} of ${pages}` : 'No matches'}</span>
            <button type="button" className={secondary} disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next</button>
          </div>
        </div>}
        {visible.map(row => {
          const from = tasks.get(row.reader_task_id);
          const to = tasks.get(row.source_task_id);
          const waiting = row.state === 'pending';
          const decide = (action: 'approve' | 'deny' | 'revoke') => void load({ action, id: row.id, revision: row.revision });
          return <article key={row.id} className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
            <h3 className="font-semibold">{!enabled && row.state === 'approved' ? 'Paused' : labels[row.state]}</h3>
            {from && to ? <Direction reader={from} source={to} /> : <p>One or both tasks are unavailable.</p>}
            <div className="flex flex-wrap items-center gap-2">
              {!bridgeId && <a className={`${link} inline-flex min-h-11 items-center`} href={'/approvals?bridge=' + encodeURIComponent(row.id)}>
                {waiting ? 'Review in Approvals' : 'View in Approvals'}
              </a>}
              {bridgeId && waiting && enabled ? <>
                <button type="button" className={primary} disabled={busy || !from || !to} onClick={() => decide('approve')}>Approve bridge</button>
                <button type="button" className={secondary} disabled={busy} onClick={() => decide('deny')}>Deny bridge</button>
              </> : (waiting || row.state === 'approved') &&
                <button type="button" className={secondary} disabled={busy} onClick={() => decide('revoke')}>
                  {waiting ? 'Withdraw request' : 'Revoke bridge'}
                </button>}
            </div>
          </article>;
        })}
      </>}
    </div>
  </section>;
}
