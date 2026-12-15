'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageSquare, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { BREAK_GLASS_STORAGE_KEY, csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import { diagnosticMessage } from '@/lib/logging';
import { link, quiet, secondary } from './controls';
import { formatTime } from './inbox';

const contextSchema = z.object({
  id: z.string().uuid(), title: z.string(), session_id: z.string().min(1),
  message: z.object({
    ordinal: z.number().int(), role: z.string(), content: z.string(),
    observed_at: z.string().refine(value => Number.isFinite(Date.parse(value))),
  }).nullable(),
});
type Context = z.infer<typeof contextSchema>;
const unavailable = 'This message is unavailable. Check your access to the question and session.';
const failure = (cause: string) => diagnosticMessage({
  consequence: 'Unable to load the latest message', moduleProcess: 'Approval / session context', cause,
});

export function ApprovalContext({ id }: { id: string }) {
  const [result, setResult] = useState<Context | string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const csrf = useRef('');
  const clear = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setResult(null);
  }, []);
  const checkIdentity = useCallback(() => {
    if (csrf.current === csrfCookie()) return true;
    clear();
    window.location.reload();
    return false;
  }, [clear]);

  const refresh = useCallback(async () => {
    clear();
    if (document.hidden || !checkIdentity()) return;
    if (!contextSchema.shape.id.safeParse(id).success) { setResult(unavailable); return; }
    const controller = new AbortController();
    pending.current = controller;
    const current = () => pending.current === controller && !document.hidden && checkIdentity();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`/api/v1/approvals/${encodeURIComponent(id)}/context`, {
        headers: uiAuthHeaders(), cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (!current()) return;
      if (response.status === 401) {
        window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname));
        return;
      }
      if (!response.ok) {
        setResult(response.status === 403 || response.status === 404 ? unavailable : failure(`HTTP ${response.status}`));
        return;
      }
      const parsed = contextSchema.safeParse(await response.json());
      if (!current()) return;
      setResult(parsed.success && parsed.data.id === id ? parsed.data : failure('unexpected context response'));
    } catch {
      if (current()) setResult(failure(controller.signal.aborted ? 'request timed out after 15 seconds' : 'request or response failed'));
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }, [clear, checkIdentity, id]);

  useEffect(() => {
    csrf.current = csrfCookie();
    function onVisibility() {
      if (document.hidden) clear();
      else if (!pending.current) void refresh();
    }
    function onRestore(event: PageTransitionEvent) {
      if (event.persisted) onVisibility();
    }
    function onStorage(event: StorageEvent) {
      if (!event.key || event.key === BREAK_GLASS_STORAGE_KEY) {
        clear();
        window.location.reload();
      }
    }
    void refresh();
    // Another window can sign out while this one stays visible. Only check
    // the local identity cookie here, never poll for more transcript data.
    const timer = window.setInterval(checkIdentity, 2000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', onRestore);
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', onRestore);
      window.removeEventListener('storage', onStorage);
      pending.current?.abort();
      pending.current = null;
    };
  }, [clear, checkIdentity, refresh]);

  const data = typeof result === 'string' ? null : result;
  const message = data?.message;
  return <div className="space-y-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
      <a className={`${link} inline-flex min-h-10 items-center gap-1`} href={`/approvals?id=${encodeURIComponent(id)}`}>
        <ArrowLeft size={16} aria-hidden="true" /> Back to question
      </a>
      <button type="button" className={secondary} disabled={result === null} aria-label="Refresh latest message" onClick={refresh}>
        <RefreshCw size={16} aria-hidden="true" className={result === null ? 'animate-spin' : ''} /> Refresh
      </button>
    </div>
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Latest message</h1>
      {data && <p className={`text-sm ${quiet}`} dir="auto">{data.title}</p>}
    </header>
    {result === null && <p role="status" className={quiet}>Loading the latest message…</p>}
    {typeof result === 'string' && <p role="alert"
      className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      {result}
    </p>}
    {data && <article aria-label="Latest session message" className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-x-4 border-b border-slate-200 px-4 py-1 text-sm dark:border-slate-800 sm:px-6">
        {message && <div className="flex flex-wrap items-center gap-x-2 py-2" role="status">
          <strong className="font-semibold capitalize" dir="auto">{message.role}</strong>
          <span className={`tabular-nums ${quiet}`}>#{message.ordinal}</span>
          <time dateTime={message.observed_at} className={`text-xs ${quiet}`}>{formatTime(message.observed_at)}</time>
        </div>}
        <a className={`${link} inline-flex min-h-10 items-center gap-1.5`} href={`/dashboard?session=${encodeURIComponent(data.session_id)}`}>
          <MessageSquare size={15} aria-hidden="true" /> Open session
        </a>
      </header>
      {message
        ? <p dir="auto" className="whitespace-pre-wrap p-4 text-[15px] leading-7 sm:p-6">{message.content || 'This message has no text.'}</p>
        : <p role="status" className={`p-4 sm:p-6 ${quiet}`}>No messages recorded yet.</p>}
    </article>}
  </div>;
}
