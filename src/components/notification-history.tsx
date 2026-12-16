'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, RefreshCw } from 'lucide-react';
import type { NotificationApi } from './notifications/client';
import { deliverySource, upgradeVersion } from './notifications/model';
import { button as BUTTON, link, note } from './notifications/styles';
import { notificationEvents, type NotificationDeliveryStatus, type NotificationHistoryGroup, type NotificationHistoryRow } from '@/lib/notification-types';

const STATUS_STYLE: Record<NotificationDeliveryStatus, string> = {
  queued: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
  sent: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  retrying: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  skipped: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};
const LABELS = new Map<string, string>([...notificationEvents, ['notification.test', 'Test notification']]);
const STATUS = { queued: 'Pending', sent: 'Delivered', failed: 'Failed', retrying: 'Retrying', skipped: 'Skipped' };
const destination = (attempt: NotificationHistoryRow) =>
  attempt.provider === 'smtp' ? 'Email (SMTP)' : 'Bark · ' + attempt.device_nickname;

function Status({ status }: { status: NotificationDeliveryStatus }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status]}`}>{STATUS[status]}</span>;
}

function HistoryEvent({ event, singleDevice }: { event: NotificationHistoryGroup; singleDevice: boolean }) {
  const byDevice = new Map<string, NotificationHistoryRow[]>();
  for (const attempt of event.attempts) {
    const deviceAttempts = byDevice.get(attempt.device_id);
    if (deviceAttempts) deviceAttempts.push(attempt);
    else byDevice.set(attempt.device_id, [attempt]);
  }
  const first = event.attempts[0];
  const release = upgradeVersion(first.kind, first.object_id);
  const source = deliverySource(first.kind, first.object_id);
  const message = event.attempts.find(attempt => attempt.body)?.body;

  return <details className="group">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden size={14} className="shrink-0 text-slate-500 group-open:rotate-90" />
      <span className="min-w-0 flex-1 basis-32">
        <span className="block font-medium text-slate-800 dark:text-slate-200">
          {release ? 'PCP upgraded to ' + release : LABELS.get(first.kind) ?? first.title}
        </span>
        <time className="block text-xs text-slate-500 dark:text-slate-400" dateTime={event.event_at}>{new Date(event.event_at).toLocaleString()}</time>
      </span>
      <span className="flex min-w-0 flex-wrap gap-1.5">
        {[...byDevice.values()].map(([latest]) => <span key={latest.device_id}
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          {!singleDevice && <span>{destination(latest)}</span>}
          <Status status={latest.status} />
        </span>)}
      </span>
    </summary>
    <div className="space-y-3 border-t border-slate-100 bg-slate-50 px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-950">
      {message && <p className="whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">{message}</p>}
      {source && <Link href={source.href} prefetch={false} className={link + ' inline-block py-1'}>{source.label}</Link>}
      {[...byDevice.entries()].map(([id, attempts]) => (
        <section key={id} className="space-y-1.5">
          {!singleDevice && <h4 className="break-words font-medium text-slate-800 dark:text-slate-200">{destination(attempts[0])}</h4>}
          {attempts[0].status === 'failed' && <p className={note}>{attempts[0].provider === 'smtp'
            ? 'Check the saved SMTP connection and verification in Email settings.'
            : 'Edit this Bark device to review its key and subscriptions.'}</p>}
          <ul className="space-y-1.5">
            {attempts.map(attempt => <li key={attempt.id} className="rounded-md border border-slate-200 px-3 py-2 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <Status status={attempt.status} />
                {attempt.status !== 'queued' && <span>Attempt {attempt.attempt}</span>}
                <time dateTime={attempt.created_at}>{new Date(attempt.created_at).toLocaleString()}</time>
              </div>
              {attempt.detail && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{attempt.detail}</p>}
            </li>)}
          </ul>
        </section>
      ))}
    </div>
  </details>;
}

export function NotificationHistory({ api, deviceId, revision }: { api: NotificationApi; deviceId?: string; revision: number }) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [history, setHistory] = useState<NotificationHistoryGroup[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadHistory() {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ group_by: 'event' });
      const before = cursors.at(-1);
      if (before) params.set('before', before);
      if (deviceId) params.set('device_id', deviceId);
      try {
        const result = await api<{ history: NotificationHistoryGroup[]; next_cursor: string | null }>(
          'history?' + params, 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setHistory(result.history);
        setNextCursor(result.next_cursor);
        if (scroll.current) scroll.current.scrollTop = 0;
      } catch {
        if (controller.signal.aborted) return;
        setError('Could not load delivery activity. Refresh history to try again.');
        setHistory([]);
        setNextCursor(null);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void loadHistory();
    return () => controller.abort();
  }, [api, cursors, deviceId]);

  // Start the next fetch at the newest page after a test is sent.
  useEffect(() => { if (revision) setCursors([null]); }, [revision]);

  return <section className="min-w-0 border-t border-slate-200 pt-3 dark:border-slate-800" aria-busy={loading}>
    <div className="mb-2 flex items-center justify-between gap-3">
      <p className={note}>{deviceId === 'smtp' ? 'Email delivery history' : deviceId
        ? 'Device delivery history' : 'Bark and SMTP delivery history. Delivered means the provider accepted the message.'}</p>
      <button type="button" onClick={() => setCursors([null])} disabled={loading} aria-label="Refresh notification history" className={BUTTON}>
        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
      </button>
    </div>
    {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
    {!error && !history.length && <p className="text-sm text-slate-500 dark:text-slate-400">{loading
      ? 'Loading delivery history…'
      : 'No deliveries recorded. Check the subscribed events for each destination. Disabled events are not queued.'}</p>}
    {history.length > 0 && (
      <div ref={scroll} tabIndex={0} role="region" aria-label="Delivery events" className="max-h-80 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-800">
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {history.map(event => <li key={event.event_id}><HistoryEvent event={event} singleDevice={Boolean(deviceId)} /></li>)}
        </ul>
      </div>
    )}
    {(cursors.length > 1 || nextCursor) && <div className="mt-2 flex items-center justify-between gap-2">
      <button type="button" disabled={loading || cursors.length === 1} onClick={() => setCursors(current => current.slice(0, -1))} className={BUTTON}>Newer</button>
      <span className="text-xs text-slate-500 dark:text-slate-400">Page {cursors.length}</span>
      <button type="button" disabled={loading || !nextCursor} onClick={() => nextCursor && setCursors(current => [...current, nextCursor])} className={BUTTON}>Older</button>
    </div>}
  </section>;
}
