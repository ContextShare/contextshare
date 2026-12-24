'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { expireLights, presenceLights, type Connection, type Light, type Lights } from '@/lib/presence';

const empty = presenceLights([], [], 0);
const Presence = createContext(empty);
type Revisions = { sessions: string; tasks: string };
const RevisionsContext = createContext<Revisions | null>(null);

// All three views use the same poll. An unsuccessful read leaves its revision
// pending for the next poll. Never restart a slow request on every heartbeat.
export function useLiveRefresh(kind: keyof Revisions, ready: boolean,
  load: (signal: AbortSignal) => Promise<boolean | undefined>) {
  const revisions = useContext(RevisionsContext);
  const seen = useRef(revisions?.[kind]);
  const pending = useRef<AbortController>();
  const latest = useRef(load);
  useEffect(() => { latest.current = load; });
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = undefined;
  }, [ready]);
  useEffect(() => {
    const revision = revisions?.[kind];
    if (!ready || !revision || seen.current === revision || pending.current || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    void latest.current(controller.signal).then(applied => {
      if (applied && !controller.signal.aborted) seen.current = revision;
    }).finally(() => {
      window.clearTimeout(timer);
      if (pending.current === controller) pending.current = undefined;
    });
  }, [revisions, kind, ready]);
}

/** One lightweight poll per page, independent of task drafts and the transcript. */
export function PresenceProvider({ children }: { children: ReactNode }) {
  const [lights, setLights] = useState(empty);
  const [revisions, setRevisions] = useState<Revisions | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    let pending: AbortController | undefined;
    let refreshTimer: number | undefined;
    let expiryTimer: number | undefined;
    let snapshot = empty;
    let pollMs = empty.refreshSeconds * 1000;
    let receivedAt = 0;
    const identity = uiAuthHeaders();
    function sameIdentity() {
      const headers = uiAuthHeaders();
      if (headers.Authorization === identity.Authorization && headers['X-PCP-CSRF'] === identity['X-PCP-CSRF']) return true;
      setDenied(true);
      window.location.reload();
      return false;
    }

    // Use elapsed time from receipt so a skewed desktop clock does not keep a
    // session live. A slow or suspended poll cannot extend the last heartbeat.
    function expire() {
      clearTimeout(expiryTimer);
      const now = snapshot.asOf + Math.max(0, Date.now() - receivedAt);
      const current = expireLights(snapshot, now);
      setLights(current);
      if (current.leases.length) {
        expiryTimer = window.setTimeout(expire, current.leases[0].until - now);
      }
    }
    async function refresh() {
      if (pending || !sameIdentity()) return;
      clearTimeout(refreshTimer);
      const started = performance.now();
      const controller = new AbortController();
      pending = controller;
      const timeout = window.setTimeout(() => controller.abort(), 5_000);
      try {
        const res = await fetch('/api/v1/presence', {
          headers: identity,
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });
        if (pending !== controller || !sameIdentity()) return;
        if ([401, 403].includes(res.status)) {
          setDenied(true);
          window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
          return;
        }
        if (!res.ok) throw Error('Unavailable');
        const data: Lights = await res.json();
        if (pending === controller && sameIdentity()) {
          const sessions = res.headers.get('X-PCP-Sessions-Revision');
          const tasks = res.headers.get('X-PCP-Tasks-Revision');
          if (sessions && tasks) setRevisions({ sessions, tasks: sessions + '.' + tasks });
          snapshot = data;
          pollMs = data.refreshSeconds * 1000;
          receivedAt = Date.now();
          expire();
          setUnavailable(false);
        }
      } catch {
        if (pending === controller) {
          snapshot = empty;
          expire();
          setUnavailable(true);
        }
      } finally {
        clearTimeout(timeout);
        if (pending === controller) {
          pending = undefined;
          refreshTimer = window.setTimeout(refresh, Math.max(250, pollMs - (performance.now() - started)));
        }
      }
    }
    function resume() {
      if (!document.hidden) {
        expire();
        void refresh();
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      clearTimeout(refreshTimer);
      clearTimeout(expiryTimer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      pending?.abort();
      pending = undefined;
    };
  }, []);
  if (denied) return null;
  return (
    <Presence.Provider value={lights}>
      {unavailable && (
        <p role="status" className="text-center text-xs text-amber-700">
          Live activity is unavailable. Retrying automatically.
        </p>
      )}
      <RevisionsContext.Provider value={revisions}>{children}</RevisionsContext.Provider>
    </Presence.Provider>
  );
}

export function useLights() {
  return useContext(Presence);
}
export function PresenceLight({ state, task = false }: { state?: Light; task?: boolean }) {
  if (!state) return null;
  const label = state === 'problem' ? 'Out of sync or heartbeat lost' : 'Live activity';
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`pcp-light ${state === 'problem' ? 'pcp-problem' : task ? 'pcp-task-live' : 'pcp-session-live'}`}
    />
  );
}

const connectionLabels: Record<Connection, string> = {
  working: 'Working', idle: 'Idle', connected: 'Connected', lost: 'Inactive', closed: 'Closed',
};

export function SessionConnectionStatus({ connection }: { connection?: Connection }) {
  if (!connection) return null;
  return <span className={`text-xs ${connection === 'lost' ? 'text-rose-700 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}`}>
    {connectionLabels[connection]}
  </span>;
}
