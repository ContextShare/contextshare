'use client';

import { useSitePreferences } from '@/components/site-preferences';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, RefreshCw, Settings2 } from 'lucide-react';
import type { NotificationInbox } from '@/lib/notification-types';
import { inboxChange, type NotificationApi, useNotificationApi } from './client';
import { sourceLink, unreadBadge, unreadText } from './model';
import { button, focus, link, muted, note, warning } from './styles';

function useInbox(api: NotificationApi | null, compact: boolean) {
  const { bellSeconds } = useSitePreferences();
  const [data, setData] = useState<NotificationInbox | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>();
  const before = cursors.at(-1);
  const refresh = useCallback(() => {
    if (!api || document.hidden) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    const query = new URLSearchParams({ limit: compact ? '8' : '20' });
    if (before) query.set('before', before);
    api<NotificationInbox>('inbox?' + query, 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      setError('');
    }).catch(() => {
      if (controller.signal.aborted) return;
      setData(null);
      setError('Inbox unavailable. Refresh to check for new notifications.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
  }, [api, before, compact]);
  useEffect(() => {
    if (!api) { setData(null); return; }
    refresh();
    const visible = () => {
      if (document.hidden) {
        pending.current?.abort();
        setData(null);
        setLoading(true);
      } else refresh();
    };
    // One periodic read for the persistent bell. The full list is refreshed
    // by explicit actions, visibility changes and same-tab read receipts.
    const timer = compact ? window.setInterval(refresh, bellSeconds * 1000) : undefined;
    document.addEventListener('visibilitychange', visible);
    window.addEventListener(inboxChange, refresh);
    return () => {
      pending.current?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener(inboxChange, refresh);
    };
  }, [api, compact, refresh, bellSeconds]);

  async function mark(body: { id: string; read: boolean } | { all: true }) {
    if (!api || saving) return;
    setSaving(true);
    try {
      await api('inbox', 'PATCH', body);
      window.dispatchEvent(new Event(inboxChange));
    } catch { setError('Read status could not be saved. Refresh the inbox and try again.'); }
    finally { setSaving(false); }
  }
  function page(older: boolean) {
    const next = data?.next_cursor;
    pending.current?.abort();
    setData(null);
    setLoading(true);
    setCursors(old => older && next ? [...old, next] : old.slice(0, -1));
  }
  return { data, loading, saving, error, refresh, mark, page, canGoBack: !!before };
}

function InboxItems({ inbox, compact = false }: { inbox: ReturnType<typeof useInbox>; compact?: boolean }) {
  const { data, loading, saving, error, refresh, mark, page, canGoBack } = inbox;
  return <div className="min-w-0 text-sm [overflow-wrap:anywhere]" aria-busy={loading || saving}>
    <div className="flex flex-wrap items-center justify-between gap-2 p-3">
      <div>
        <h3 className="font-semibold">{compact ? 'Notifications' : 'Inbox'}</h3>
        <p role="status" className={note}>{data ? unreadText(data.unread) : loading ? 'Loading inbox…' : 'Unable to load'}</p>
      </div>
      <div className="flex items-center gap-1">
        {!!data?.unread && <button type="button" className={link + ' inline-flex items-center gap-1 p-1'}
          disabled={saving || loading} onClick={() => void mark({ all: true })}>
          <CheckCheck size={16} aria-hidden />Mark all read
        </button>}
        <button type="button" className={button + ' !px-2'} disabled={saving || loading}
          aria-label="Refresh inbox" onClick={refresh}>
          <RefreshCw aria-hidden size={15} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
    </div>
    {error && <p role="alert" className={warning + ' px-3 pb-3'}>{error}</p>}
    {data && !data.items.length && <p className={muted + ' px-3 pb-4'}>
      {canGoBack ? 'No older notifications.' : 'Your inbox is empty. Choose which events appear here in notification settings.'}
    </p>}
    {!!data?.items.length && <ul className="divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
      {data.items.map(item => {
        const unread = !item.read_at;
        const source = sourceLink(item.href);
        return <li key={item.id} className={'space-y-1 px-3 py-2.5 ' + (unread ? 'bg-sky-50/70 dark:bg-sky-950/40' : '')}>
          <p className="flex items-baseline gap-1.5 font-medium">
            {unread && <span className="shrink-0 rounded-full bg-sky-600 px-1.5 py-0.5 text-[11px] font-semibold text-white dark:bg-sky-400 dark:text-slate-950">New</span>}
            {item.title}
          </p>
          {item.body && <p className={muted + ' whitespace-pre-wrap'}>{item.body}</p>}
          <time className={note} dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {source && <Link href={source.href} prefetch={false} className={link + ' py-1'}>{source.label}</Link>}
            <button type="button" className={link + ' ml-auto py-1'} disabled={saving}
              onClick={() => void mark({ id: item.id, read: unread })}>
              {unread ? 'Mark read' : 'Mark unread'}
            </button>
          </div>
        </li>;
      })}
    </ul>}
    {!compact && (canGoBack || data?.next_cursor) && <div className="flex justify-between gap-2 p-3">
      <button type="button" className={button} disabled={!canGoBack || loading || saving} onClick={() => page(false)}>Newer</button>
      <button type="button" className={button} disabled={!data?.next_cursor || loading || saving} onClick={() => page(true)}>Older</button>
    </div>}
  </div>;
}

export function SettingsInbox({ api }: { api: NotificationApi }) {
  const inbox = useInbox(api, false);
  return <div className="rounded-lg border border-slate-200 dark:border-slate-800"><InboxItems inbox={inbox} /></div>;
}

export function NotificationBell() {
  const api = useNotificationApi();
  const inbox = useInbox(api, true);
  const count = api ? inbox.data?.unread : undefined;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div ref={root} className="shrink-0 sm:relative">
    <button ref={trigger} aria-label="Notifications" title="Notifications" type="button"
      aria-describedby="pcp-unread-count" aria-controls={open ? 'pcp-inbox' : undefined}
      aria-expanded={open} data-unread={count}
      className={`relative flex h-10 w-9 items-center justify-center rounded-md border sm:w-10 ${focus} ${open
        ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200'
        : 'border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'}`}
      onClick={() => { if (!open) inbox.refresh(); setOpen(!open); }}>
      <Bell size={18} aria-hidden />
      {!!count && <span aria-hidden className="absolute -right-1 -top-1.5 min-w-4 rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-4 tabular-nums text-white">{unreadBadge(count)}</span>}
    </button>
    <span className="sr-only" id="pcp-unread-count">{count === undefined ? 'Unread count unavailable' : unreadText(count)}</span>
    {open && <section id="pcp-inbox" aria-label="Notification inbox"
      onClick={event => { if ((event.target as Element).closest('a')) setOpen(false); }}
      className="absolute inset-x-2 top-full z-30 mt-2 max-h-[calc(100dvh-5.5rem-var(--pcp-nav-bottom))] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white text-slate-950 shadow-xl sm:left-auto sm:right-0 sm:w-96 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      {api ? <InboxItems inbox={inbox} compact /> :
        <p role="alert" className={muted + ' p-3'}>Session changed. Reload the page to check your inbox.</p>}
      <Link href="/settings#notifications" className={link + ' sticky bottom-0 flex items-center gap-2 border-t border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900'}>
        <Settings2 size={16} aria-hidden />Notification settings
      </Link>
    </section>}
  </div>;
}
