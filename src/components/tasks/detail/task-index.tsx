'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { TaskIndexPage } from '@/lib/task-search-index';

const action = 'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800';

export function TaskIndex({taskId}: {taskId: string}) {
  return <IndexPage key={taskId} taskId={taskId} />;
}

function IndexPage({taskId}: {taskId: string}) {
  const [page, setPage] = useState(1);
  const [nonce, update] = useState(0);
  const [data, setData] = useState<TaskIndexPage | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const csrf = csrfCookie();
    const query = new URLSearchParams({task_id: taskId, page: String(page)});
    setData(null);
    setError(false);
    fetch('/api/v1/search/task-index?' + query, {signal: controller.signal, headers: uiAuthHeaders(), cache: 'no-store', redirect: 'error'})
      .then(async response => {
        if (!response.ok) throw Error();
        const snapshot: TaskIndexPage = await response.json();
        if (!csrf || csrf !== csrfCookie() || snapshot.taskId !== taskId || snapshot.page !== page) throw Error();
        if (!controller.signal.aborted) {
          if (page > 1 && !snapshot.rows.length) setPage(1);
          else setData(snapshot);
        }
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [taskId, page, nonce]);

  return <section aria-label="Task search index" className="min-w-0 space-y-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status" className="text-xs text-slate-600 dark:text-slate-300">
        {data ? <>{data.total.toLocaleString()} visible {data.total === 1 ? 'session' : 'sessions'} · Checked {new Date(data.checkedAt).toLocaleTimeString()}</>
          : error ? 'Could not load the task index. Check your access and try again.' : 'Checking the search index…'}
      </span>
      <button type="button" className={action} disabled={!data && !error} onClick={() => update(n => n + 1)}>
        <RefreshCw aria-hidden size={14} /> Refresh
      </button>
    </div>
    {data && (data.total === 0 ? <p>No linked sessions are visible for this task.</p> : <>
      {data.state !== 'available' && <p className="rounded-md bg-slate-100 p-3 dark:bg-slate-800">
        {data.state === 'unconfigured' ? 'OpenSearch is not configured.' : 'OpenSearch coverage is unavailable.'} Showing the core catalog.
      </p>}
      <ul className="divide-y divide-slate-200 dark:divide-slate-700">
        {data.rows.map(({id, title, messages, indexed}) => <li key={id} className="space-y-1.5 py-3">
          <a className="font-medium text-primary-700 underline-offset-2 hover:underline dark:text-primary-300 [overflow-wrap:anywhere]"
            href={'/dashboard?session=' + encodeURIComponent(id)}>{title || id}</a>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-slate-600 dark:text-slate-300">
            <span>{messages.toLocaleString()} core messages</span>
            {indexed ? <>
              <span>{indexed.messages.toLocaleString()} indexed</span>
              <span>{indexed.passages.toLocaleString()} vector passages</span>
              <span>{indexed.ready ? 'Semantic processing complete' : 'Semantic processing pending'}</span>
              {indexed.messages !== messages && <span className="font-medium text-amber-800 dark:text-amber-300">Counts differ</span>}
            </> : data.state === 'available' && <span>No index entry</span>}
          </div>
        </li>)}
      </ul>
      {data.total > data.pageSize && <div className="flex flex-wrap items-center justify-center gap-3">
        <button type="button" className={action} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
        <button type="button" className={action} disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </>)}
  </section>;
}
