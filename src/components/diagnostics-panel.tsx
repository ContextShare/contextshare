'use client';

/**
 * What this deployment is, and what it has been doing.
 *
 * Both questions were previously answerable only by probing the API by hand.
 * That matters more than it sounds: a deployment can be healthy, authenticate,
 * serve its data, and still be missing an entire feature line because it was
 * built from a branch that never received it — from the outside that looks
 * identical to a bug, because the routes just 404.
 *
 * So this states the build, the database, the environment, which features are
 * actually present, and the recent activity, in one place.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ChevronRight, RefreshCw, XCircle } from 'lucide-react';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { uiAuthHeaders, type SignedInUser } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { SearchIndexStatus, TaskIndex } from '@features/search/widgets';
import { SessionDiagnostics } from './session-health/diagnostics';

type Feature = {
  id: string;
  label: string;
  migration: string;
  routes: string[];
  description: string;
  present: boolean;
};

type ConfigIssue = { key: string; severity: string; problem: string };

type Diagnostics = {
  build: { version: string; commit: string | null; branch: string | null; runtime: string; environment: string };
  database: { ok: boolean; latencyMs: number | null; error: string | null };
  counts: Record<string, number> | null;
  migrations: Array<{ version: string; appliedAt: string | null }>;
  config: ConfigIssue[];
  features: Feature[];
};

type EventRow = {
  id: string;
  action: string;
  actor: string;
  session_id: string | null;
  session_title: string | null;
  details: Record<string, unknown>;
  details_text?: string | null;
  created_at: string;
};

const CARD = 'rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900';
const LABEL = 'text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';

export function DiagnosticsPanel({ user }: { user: SignedInUser }) {
  const admin = user.is_admin;
  const searchEnabled = useComponentEnabled('contextsearch');
  const taskId = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('task_id');
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const [data, setData] = useState<Diagnostics | null>(null);
  const [version, setVersion] = useState('');
  const probe = useRef<AbortController | null>(null);
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [eventLoading, setEventLoading] = useState(true);
  const [eventPage, setEventPage] = useState(1);
  const [eventQuery, setEventQuery] = useState('');
  const [eventRefresh, setEventRefresh] = useState(0);
  const [highlightedQuery, setHighlightedQuery] = useState('');
  const [eventHasMore, setEventHasMore] = useState(false);
  const [eventError, setEventError] = useState('');
  const eventScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible) {
      setEvents(null);
      setHighlightedQuery('');
      setEventHasMore(false);
      return;
    }
    const controller = new AbortController();
    setEventLoading(true);
    setEventError('');
    async function loadEvents() {
      try {
        const params = new URLSearchParams({ limit: '25', page: String(eventPage), q: eventQuery.trim() });
        const response = await fetch(`/api/v1/events?${params}`, {
          headers: uiAuthHeaders(), cache: 'no-store', signal: controller.signal,
        });
        const list = await readJsonResponse(response, {
          consequence: 'Unable to read the activity log',
          moduleProcess: 'settings / event request',
          fallbackCause: 'the events endpoint did not return JSON',
        });
        if (!response.ok || list.error) throw new Error(list.error || 'Unable to read the activity log.');
        if (controller.signal.aborted) return;
        setEvents(list.events as EventRow[]);
        setHighlightedQuery(list.query ?? '');
        setEventHasMore(list.has_more === true);
        if (eventScroll.current) eventScroll.current.scrollTop = 0;
      } catch (err) {
        if (controller.signal.aborted) return;
        setEventError(diagnosticMessage({
          consequence: 'Unable to read the activity log',
          moduleProcess: 'settings / event request',
          cause: errorCause(err),
        }));
        setEvents([]);
        setEventHasMore(false);
      } finally {
        if (!controller.signal.aborted) setEventLoading(false);
      }
    }
    const timer = window.setTimeout(() => void loadEvents(), 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [eventPage, eventQuery, eventRefresh, visible]);

  const load = useCallback(async () => {
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    setData(null);
    setVersion('');
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/v1/diagnostics', {
        headers: uiAuthHeaders(), cache: 'no-store', signal: controller.signal,
      });
      const diag = await readJsonResponse(response, {
        consequence: 'Unable to read diagnostics',
        moduleProcess: 'settings / diagnostics request',
        fallbackCause: 'the diagnostics endpoint did not return JSON',
      });
      if (controller.signal.aborted) return;
      if (!response.ok || diag.error) {
        setError(response.status === 404
          ? 'This deployment does not serve /api/v1/diagnostics, so it was built before this panel existed.'
          : diag.error || 'Unable to read diagnostics.');
        return;
      }
      setVersion(diag.build.version);
      if (admin && diag.debug_enabled === true) setData(diag as Diagnostics);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(diagnosticMessage({
        consequence: 'Unable to read diagnostics',
        moduleProcess: 'settings / diagnostics request',
        cause: `browser could not reach the diagnostics endpoint; ${errorCause(err)}`,
      }));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [admin]);

  useEffect(() => {
    if (!document.hidden) void load();
    const recheck = () => {
      setVisible(!document.hidden);
      if (document.hidden) {
        probe.current?.abort();
        setData(null);
      } else void load();
    };
    document.addEventListener('visibilitychange', recheck);
    return () => {
      probe.current?.abort();
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [load]);

  function refreshAll() {
    void load();
    setEventPage(1);
    setEventRefresh(value => value + 1);
  }

  return (
    <div className="min-w-0 space-y-6">
      <h1 className="text-xl font-semibold">Health &amp; diagnostics</h1>
      {visible && user.method === 'oidc' && searchEnabled && taskId && /^[\w-]{1,256}$/.test(taskId) && (
        <section aria-labelledby="task-index-heading" className={CARD}>
          <h2 id="task-index-heading" className="font-semibold">Task index coverage</h2>
          <a className="mb-3 inline-block text-sm text-primary-700 underline dark:text-primary-300"
            href={'/tasks/' + encodeURIComponent(taskId)}>{taskId}</a>
          <TaskIndex taskId={taskId} />
        </section>
      )}
      <div className={CARD}>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="rounded-md bg-slate-950 p-3 text-white dark:bg-sky-400 dark:text-slate-950">
            <Activity size={22} aria-hidden />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold text-slate-950 dark:text-white">{admin && data ? 'Deployment diagnostics' : 'Installed version'}</h2>
          </div>
          <button
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            aria-label="Refresh deployment and events"
            onClick={refreshAll}
            disabled={loading}
            type="button"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
            {error}
          </div>
        )}

        {version && !data && <p className="text-sm">ContextShare {version}</p>}
        {admin && version && !data && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          Debug mode is off. Enable it in <a className="underline" href="#deployment">Admin Settings → Deployment</a> to view deployment checks.
        </p>}
        {admin && data && (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Version" value={data.build.version} />
              <Stat label="Environment" value={data.build.environment} />
              <Stat label="Commit" value={data.build.commit ? data.build.commit.slice(0, 8) : 'unknown'} />
              <Stat
                label="Database"
                value={data.database.ok ? `ok (${data.database.latencyMs} ms)` : 'unreachable'}
                tone={data.database.ok ? 'ok' : 'error'}
              />
            </dl>

            {data.build.branch && (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Built from <span className="font-mono">{data.build.branch}</span> on {data.build.runtime}
              </p>
            )}

            {!data.database.ok && data.database.error && (
              <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                {data.database.error}
              </p>
            )}

            {data.counts && (
              <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
                {Object.entries(data.counts).map(([key, value]) => (
                  <Stat key={key} label={key.replace(/_/g, ' ')} value={value.toLocaleString()} />
                ))}
              </dl>
            )}

            {data.config.length > 0 && (
              <div className="mt-5">
                <p className={LABEL}>Configuration</p>
                <ul className="mt-2 space-y-2">
                  {data.config.map((issue) => (
                    <li
                      key={issue.key}
                      className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
                    >
                      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                      <span>
                        <span className="font-mono font-semibold">{issue.key}</span> {issue.problem}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-5">
              <p className={LABEL}>Features in this build</p>
              <ul className="mt-2 space-y-1.5">
                {data.features.map((feature) => (
                  <li key={feature.id} className="flex items-start gap-2 text-sm">
                    {feature.present
                      ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      : <XCircle size={15} className="mt-0.5 shrink-0 text-slate-400 dark:text-slate-600" />}
                    <span className={feature.present ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400 dark:text-slate-500'}>
                      <span className="font-medium">{feature.label}</span>
                      <span className="text-slate-500 dark:text-slate-400"> — {feature.description}</span>
                      {!feature.present && (
                        <span className="text-slate-400 dark:text-slate-500"> (needs {feature.migration})</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </div>

      {user.method === 'oidc' && <SessionDiagnostics owner={user.user_id} visible={visible} />}
      {visible && user.method !== 'recovery' && searchEnabled && <SearchIndexStatus />}
      <section className={`${CARD} min-w-0`} aria-labelledby="event-log-heading" aria-busy={eventLoading}>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className={LABEL}>Recent activity</p>
            <h2 id="event-log-heading" className="text-lg font-semibold text-slate-950 dark:text-white">Event log</h2>
          </div>
        </div>
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
          Every recorded write, newest first. Search covers actions, actors, session titles, and event details.
        </p>
        <label className="mb-3 block">
          <span className="sr-only">Search event log</span>
          <input
            type="search"
            maxLength={120}
            value={eventQuery}
            onChange={(event) => {
              setEventQuery(event.target.value);
              setEventPage(1);
            }}
            placeholder="Search event log"
            className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-sky-400"
          />
        </label>

        {eventError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{eventError}</p>}
        {!eventLoading && !eventError && events?.length === 0 && (
          <p className="text-sm text-slate-500 dark:text-slate-400">{highlightedQuery ? 'No matching events.' : 'Nothing recorded yet.'}</p>
        )}

        {events !== null && events.length > 0 && (
          <div ref={eventScroll} tabIndex={0} role="region" aria-label="Event entries" className="max-h-[min(28rem,60vh)] overflow-auto rounded-md border border-slate-200 dark:border-slate-800">
            <table className="w-full table-fixed text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-slate-200 bg-white text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                <tr>
                  {/* Below lg, allocate all 100% so the expanded cell's colSpan cannot widen hidden columns. */}
                  <th className="hidden w-[24%] px-3 py-2 font-semibold sm:table-cell lg:w-52">When</th>
                  <th className="w-2/5 px-3 py-2 font-semibold sm:w-1/4 lg:w-1/5 2xl:w-72">Action</th>
                  <th className="hidden w-[14%] px-3 py-2 font-semibold lg:table-cell 2xl:w-56">Actor</th>
                  <th className="hidden w-[21%] px-3 py-2 font-semibold md:table-cell 2xl:w-96">Session</th>
                  <th className="w-3/5 px-3 py-2 font-semibold sm:w-[51%] md:w-[30%] lg:w-auto">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {events.map((row) => (
                  <EventEntry key={row.id} row={row} query={highlightedQuery} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-3 flex items-center justify-between gap-2">
          <button type="button" disabled={eventLoading || eventPage === 1} onClick={() => setEventPage(page => page - 1)} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-slate-700 dark:text-slate-200">Previous</button>
          <span className="text-xs text-slate-500 dark:text-slate-400">{eventLoading ? 'Loading…' : `Page ${eventPage}`}</span>
          <button type="button" disabled={eventLoading || !eventHasMore} onClick={() => setEventPage(page => page + 1)} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm disabled:opacity-40 dark:border-slate-700 dark:text-slate-200">Next</button>
        </div>
      </section>
    </div>
  );
}

function EventEntry({ row, query }: { row: EventRow; query: string }) {
  const [expanded, setExpanded] = useState(false);
  const when = new Date(row.created_at).toLocaleString();
  const session = row.session_title || row.session_id || '—';
  const details = row.details_text ?? JSON.stringify(row.details);

  return (
    <>
      <tr className="relative text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800">
        <td className="hidden truncate px-3 py-2 font-mono text-xs sm:table-cell">{when}</td>
        <td className="px-3 py-2">
          <span className="block w-fit max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <Highlight value={row.action} query={query} />
          </span>
        </td>
        <td className="hidden truncate px-3 py-2 lg:table-cell"><Highlight value={row.actor} query={query} /></td>
        <td className="hidden truncate px-3 py-2 md:table-cell"><Highlight value={session} query={query} /></td>
        <td className="px-3 py-2">
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} details for ${row.action} at ${when}`}
            onClick={() => setExpanded(open => !open)}
            className="flex w-full items-center gap-2 text-left font-mono text-xs after:absolute after:inset-0"
          >
            <ChevronRight size={15} className={`shrink-0 text-sky-600 dark:text-sky-400 ${expanded ? 'rotate-90' : ''}`} />
            <span className="truncate"><Highlight value={details} query={query} /></span>
          </button>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={5} className="bg-slate-50 px-3 py-3 [overflow-wrap:anywhere] dark:bg-slate-950">
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div><dt className={LABEL}>When</dt><dd>{when}</dd></div>
              <div><dt className={LABEL}>Action</dt><dd><Highlight value={row.action} query={query} /></dd></div>
              <div><dt className={LABEL}>Actor</dt><dd><Highlight value={row.actor} query={query} /></dd></div>
              <div>
                <dt className={LABEL}>Session</dt>
                <dd><Highlight value={session} query={query} /></dd>
                {row.session_title && row.session_id && (
                  <dd className="font-mono text-xs"><Highlight value={row.session_id} query={query} /></dd>
                )}
              </div>
            </dl>
            <pre className="mt-3 whitespace-pre-wrap font-mono text-xs"><Highlight value={row.details_text ?? JSON.stringify(row.details, null, 2)} query={query} /></pre>
          </td>
        </tr>
      )}
    </>
  );
}

function Highlight({ value, query }: { value: string; query: string }) {
  if (!query) return <>{value}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = value.split(new RegExp(`(${escaped})`, 'ig'));
  return <>{parts.map((part, index) => part.toLowerCase() === query.toLowerCase()
    ? <mark key={`${part}-${index}`} className="rounded bg-amber-200 px-0.5 text-slate-950 dark:bg-amber-500 dark:text-slate-950">{part}</mark>
    : <span key={`${part}-${index}`}>{part}</span>)}</>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'error' }) {
  const colour =
    tone === 'error'
      ? 'text-red-600 dark:text-red-400'
      : tone === 'ok'
        ? 'text-emerald-600 dark:text-emerald-400'
        : 'text-slate-950 dark:text-white';
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className={`mt-0.5 font-mono text-sm font-medium ${colour}`}>{value}</dd>
    </div>
  );
}
