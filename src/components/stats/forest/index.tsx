import { useContext, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { StatsForest } from '@/lib/stats-forest';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { control, count, panel, quiet } from '../display';
import { ContextUsageWindow } from '../context-usage';
import { ForestBrowser } from './browser';

export function TaskForest() {
  const router = useRouter();
  const [data,setData] = useState<StatsForest | null>();
  const [busy,setBusy] = useState(true);
  const [read,setRead] = useState(0);
  const { days, refresh } = useContext(ContextUsageWindow);

  useEffect(() => {
    function onFocus() {
      if (!document.hidden) setRead(n => n+1);
    }
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    const auth = uiAuthHeaders();
    const controller = new AbortController();
    let current = true;
    const timer = window.setTimeout(() => controller.abort(),30000);
    async function load() {
      const response = await fetch('/api/v1/stats/forest',{
        signal: controller.signal, redirect:'error', cache:'no-store', headers:auth,
      });
      if (!current) return;
      if (response.status === 401) router.replace('/login?next=/stats');
      if (response.status === 403 || response.status === 401) refreshComponentSettings();
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (!current) return;
      const next = uiAuthHeaders();
      if (value?.disabled || next.Authorization || !auth['X-PCP-CSRF'] ||
          auth['X-PCP-CSRF'] !== next['X-PCP-CSRF']) {
        refreshComponentSettings();
        throw new Error();
      }
      if (!Array.isArray(value?.tasks) || !Array.isArray(value?.references)) throw new Error();
      setData(value);
    }
    void load().catch(() => {if (current) setData(null);}).finally(() => {
      window.clearTimeout(timer);
      if (current) setBusy(false);
    });
    return () => { current=false; controller.abort(); window.clearTimeout(timer); };
  },[read,refresh,router]);

  return <section aria-labelledby="task-forest" aria-busy={busy} className={panel+' scroll-mt-20 overflow-hidden'}>
    <header className="flex items-start justify-between gap-2 p-4">
      <div className="min-w-0">
        <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
          <span id="task-forest">Task forest</span> {data && <span className={'text-xs font-normal '+quiet}>
            {count(data.tasks.length)} {data.tasks.length===1 ? 'task' : 'tasks'} · {count(data.tasks.filter(task => !task.parent_id).length)} roots · All time
          </span>}
        </h2>
        <p className={'mt-1 text-sm leading-5 '+quiet}>
          Unfinished tasks grow above the root, completed tasks below.<span className="hidden sm:inline"> Hover to preview or tap a point for details.</span>
        </p>
      </div>
      <button type="button" aria-label="Refresh forest" title="Refresh forest" className={control} disabled={busy}
        onClick={() => { setBusy(true); setRead(n => n+1); }}>
        <RefreshCw size={16} aria-hidden className={busy ? 'motion-safe:animate-spin' : ''} />
      </button>
    </header>
    {data ? <ContextUsageWindow.Provider value={{ days, refresh: refresh + read }}>
      <ForestBrowser data={data} refresh={()=>{setBusy(true); setRead(n=>n+1);}} />
    </ContextUsageWindow.Provider> : busy
      ? <p role="status" className={quiet+' px-4 pb-6 text-sm'}>Loading task forest…</p>
      : <p role="alert" className="px-4 pb-6 text-sm">Unable to load your task forest. Use Refresh forest to try again.</p>}
  </section>;
}
