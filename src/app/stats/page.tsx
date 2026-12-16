'use client';

import { ArrowRight, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { SiteNav } from '@/components/site-nav';
import { link, panel, quiet } from '@/components/stats/display';
import { Overview } from '@/components/stats/overview';
import { TaskForest } from '@/components/stats/forest';
import { ContextUsagePanel, ContextUsageWindow } from '@/components/stats/context-usage';
import { checkOverview, firstPage, overviewPath } from '@/components/stats/query';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { StatsOverview, StatsPage as PageQuery } from '@/lib/stats-overview';
import { refreshComponentSettings, useComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

type Days = StatsOverview['days'];
type Result = StatsOverview | 'disabled' | 'forbidden' | 'failed' | null;

function Disabled() {
  return <div role="status" className={`${panel} p-5 text-sm`}>
    <p className="font-medium">Stats is off.</p>
    <Link className={link} href="/settings#components">Manage components</Link>
  </div>;
}

// Changing Approvals also invalidates the totals. Only the server can
// recompute durations that include overlapping decision waits.
function Report({ days, query, setQuery }: {days: Days; query: PageQuery; setQuery: (value:PageQuery) => void}) {
  const router = useRouter();
  const [result, setResult] = useState<Result>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const auth = uiAuthHeaders();
    let active = true;
    function current() {
      if (!active || document.hidden) return false;
      const next = uiAuthHeaders();
      if (!next.Authorization && auth['X-PCP-CSRF'] === next['X-PCP-CSRF']) return true;
      refreshComponentSettings();
      return false;
    }
    async function load() {
      if (!auth['X-PCP-CSRF'] || !current()) return;
      const response = await fetch(overviewPath(days, query), {
        signal: controller.signal, headers: auth, redirect: 'error', cache: 'no-store',
      });
      if (!current()) return;
      if (response.status === 401) {
        setResult('forbidden');
        refreshComponentSettings();
        return router.replace('/login?next=/stats');
      }
      if (response.status === 403) return setResult('forbidden');
      if (!response.ok) throw new Error();
      const data: StatsOverview & { disabled?: boolean } = await response.json();
      if (!current()) return;
      if (data.disabled === true) {
        setResult('disabled');
        refreshComponentSettings();
        return;
      }
      checkOverview(data, days, query);
      setResult(data);
      setPending(false);
    }
    const timer = window.setTimeout(() => controller.abort(), 30000);
    void load().catch(() => { if (current()) setResult('failed'); })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [days, query, router]);

  if (!result) return <p role="status" className={`${panel} p-6 text-sm ${quiet}`}>Loading stats…</p>;
  if (result === 'disabled') return <Disabled />;
  if (result === 'forbidden') return <p role="alert">Your account does not have access to personal Stats.</p>;
  if (result === 'failed') return <p role="alert" className={`${panel} p-5 text-sm`}>
    Unable to load Stats. The session overview request failed. Refresh stats to try again.
  </p>;
  return <Overview data={result} pending={pending} change={next => {
    setPending(true);
    setQuery(next);
  }} />;
}

export default function StatsPage() {
  const router = useRouter();
  const [visible, setVisible] = useState(false);
  const [days, setDays] = useState<Days>(30);
  // Keep just these nonprivate controls across a tab switch or refresh.
  // The report and its private data still unmount when the page is hidden.
  const [query,setQuery] = useState(firstPage);
  const [refresh, setRefresh] = useState(0);
  const { settings, failed } = useComponentSettingsState();
  const enabled = useComponentEnabled('contextstats');
  const approvalsEnabled = useComponentEnabled('contextapproval');
  const available = settings?.components.find(item => item.id === 'contextstats')?.available;

  useEffect(() => {
    function show() {
      const auth = uiAuthHeaders();
      if (!auth.Authorization && !auth['X-PCP-CSRF']) {
        setVisible(false);
        router.replace('/login?next=/stats');
        return;
      }
      setVisible(!document.hidden);
    }
    function hide() { setVisible(false); }
    document.addEventListener('visibilitychange', show);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('storage', show);
    show();
    return () => {
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('storage', show);
    };
  }, [router, settings]);

  return <>
    <SiteNav />
    <main className="mx-auto max-w-6xl space-y-5 px-4 pb-12 pt-6 text-slate-950 dark:text-slate-50 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Stats</h1>
        <div className="flex flex-wrap gap-x-4">
          {visible && settings?.editable && enabled && <a className={link} href="#session-analytics">Session analytics ↓</a>}
          <Link className={link} href="/dashboard" prefetch={false}>View all sessions <ArrowRight size={16} aria-hidden /></Link>
        </div>
      </header>
      {!visible ? null : failed ? <p role="alert" className="text-sm">
        Unable to load Stats. Account settings are unavailable.{' '}
        <button type="button" className="underline" onClick={refreshComponentSettings}>Retry</button>
      </p> : !settings ? <p role="status" className={quiet}>Checking access…</p>
        : !settings.editable ? <p role="status">Sign in with a Casdoor account to see personal Stats.</p>
        : !available ? <p role="status">Stats is unavailable on this server.</p>
        : !enabled ? <Disabled /> : <ContextUsageWindow.Provider value={{ days, refresh }}>
          <TaskForest />
          <h2 id="session-analytics" className="scroll-mt-20 pt-1 text-xl font-semibold">Session analytics</h2>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className={`max-w-xl text-sm leading-6 ${quiet}`}>
              Personal sessions active in the last {days} days, excluding archived sessions.
              Totals cover each session’s full recorded activity across all pages.
            </p>
            <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
              <div role="group" aria-label="Session activity window"
                className="flex min-w-0 flex-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
                {([7, 30, 90] as const).map(value => <button key={value} type="button" aria-pressed={days === value}
                  onClick={() => {
                    if (days !== value) {
                      setDays(value);
                      setQuery(old => ({...old,page:1}));
                    }
                  }}
                  className={`min-h-9 flex-1 whitespace-nowrap rounded-md px-2 text-xs font-medium sm:px-3 sm:text-sm ${days === value
                    ? 'bg-white text-sky-800 shadow-sm dark:bg-slate-950 dark:text-sky-300'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'}`}>
                  {value} days
                </button>)}
              </div>
              <button type="button" aria-label="Refresh stats" title="Refresh stats"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                onClick={() => setRefresh(n => n + 1)}>
                <RefreshCw size={17} aria-hidden />
              </button>
            </div>
          </div>
          <ContextUsagePanel />
          <Report key={`${days}-${refresh}-${approvalsEnabled}`} days={days} query={query} setQuery={setQuery} />
        </ContextUsageWindow.Provider>}
    </main>
  </>;
}
