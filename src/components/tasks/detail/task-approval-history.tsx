'use client';

import { useEffect, useState } from 'react';
import { breakGlassToken, csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { ApprovalState } from '@/lib/approval/contract';
import { LatestMessageLink, link, quiet, secondary, Status } from '@/components/approvals/controls';
import { formatTime } from '@/components/approvals/inbox';

type Page = {
  page: number; has_more: boolean;
  items: { id: string; state: ApprovalState; title: string; answer: string | null; at: string }[];
};

export function TaskApprovalHistory({taskId}: {taskId: string}) {
  // Changing tasks must clear the previous owner's rows before the next paint.
  return <History key={taskId} taskId={taskId} />;
}

function History({taskId}: {taskId: string}) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const csrf = csrfCookie();
    const sameOwner = () => csrf && csrf === csrfCookie() && !breakGlassToken();
    const update = () => {
      if (!sameOwner()) setData(null);
      if (!document.hidden) setRefresh(value => value + 1);
    };
    async function load() {
      setData(null);
      setError('');
      const denied = 'Only the signed-in task owner can see these approvals.';
      if (!sameOwner()) return setError(denied);
      try {
        const response = await fetch('/api/v1/tasks/' + encodeURIComponent(taskId) + '/approvals?page=' + page, {
          headers: uiAuthHeaders(), cache: 'no-store', redirect: 'error', signal: controller.signal,
        });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (!sameOwner() || [401,403,404].includes(response.status)) return setError(denied);
        if (response.status === 503) return setError('Approvals are disabled.');
        if (!response.ok || body.page !== page || !Array.isArray(body.items)) throw Error();
        setData(body);
      } catch {
        if (!controller.signal.aborted) setError('Could not load task approvals.');
      }
    }
    void load();
    window.addEventListener('focus', update);
    window.addEventListener('pageshow', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      controller.abort();
      window.removeEventListener('focus', update);
      window.removeEventListener('pageshow', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [taskId, page, refresh]);

  return <div className="space-y-2 py-2 text-sm [overflow-wrap:anywhere]">
    {error ? <div role="alert" className="flex flex-wrap items-center gap-2">
      {error}<button type="button" className={link} onClick={() => setRefresh(value => value + 1)}>Retry</button>
    </div> : !data || data.page !== page ? <p role="status">Loading approvals…</p> : <>
      {!data.items.length && <p className={quiet}>{page === 1 ? 'No approvals for this task.' : 'No more approvals.'}</p>}
      <ol className="divide-y divide-slate-200 dark:divide-slate-800">
        {data.items.map(row => <li key={row.id} className="space-y-1 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a className={link + ' min-w-0 flex-1 basis-48'} href={'/approvals?id=' + encodeURIComponent(row.id)} dir="auto">{row.title}</a>
            <Status state={row.state} />
          </div>
          {row.answer && <p>Selected <bdi className="font-medium">{row.answer}</bdi></p>}
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <time className={quiet + ' text-xs'} dateTime={row.at}>{row.answer ? 'Decided' : 'Updated'} {formatTime(row.at)}</time>
            <LatestMessageLink id={row.id} title={row.title} />
          </div>
        </li>)}
      </ol>
      {(page > 1 || data.has_more) && <nav aria-label="Approval history pages" className="flex flex-wrap items-center justify-between gap-1">
        <button type="button" className={secondary} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span aria-live="polite">Page {page}</span>
        <button type="button" className={secondary} disabled={!data.has_more} onClick={() => setPage(page + 1)}>Next</button>
      </nav>}
    </>}
  </div>;
}
