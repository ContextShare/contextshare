'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, Database, ExternalLink, RefreshCw } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import type { IndexOperations, SearchStatus } from '@/lib/search-options';

const muted = 'text-xs leading-5 text-slate-600 dark:text-slate-400';
const button = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md px-2 text-sm hover:bg-slate-100 disabled:opacity-60 dark:hover:bg-slate-800';

function Coverage({label, value, total, unit}: {label: string; value?: number; total?: number; unit: string}) {
  const width = value !== undefined && total ? Math.min(100, 100 * value / total) : 0;
  return <div className="min-w-0 space-y-1.5">
    <dt className="text-sm font-medium">{label}</dt>
    <dd className="tabular-nums">
      <span className="font-semibold sm:text-xl">{value === undefined ? 'Unknown' : value.toLocaleString()}</span>
      <span className={`ml-2 ${muted}`}>{total !== undefined && <>/ {total.toLocaleString()} {unit}</>}</span>
      <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className="h-full rounded-full bg-sky-600 dark:bg-sky-400" style={{width: width + '%'}} />
      </div>
    </dd>
  </div>;
}

function storeSize(bytes: number | null) {
  if (bytes === null) return 'Unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return value.toLocaleString(undefined, {maximumFractionDigits: 1}) + ' ' + units[unit];
}

function Operations({data}: {data: IndexOperations}) {
  const number = (value: number | null) => value?.toLocaleString() ?? 'Unknown';
  const health = data.health === 'green' ? ['Green', 'All shards are allocated.', 'text-emerald-700 dark:text-emerald-300']
    : data.health === 'yellow' ? ['Yellow', 'Some replicas are unavailable.', 'text-amber-800 dark:text-amber-300']
    : data.health === 'red' ? ['Red', 'Some primary shards are unavailable.', 'text-red-700 dark:text-red-300']
    : ['Unknown', 'Shard health is unavailable.', ''];
  const metrics = [
    ['Active / total shards', number(data.active_shards) + ' / ' + number(data.total_shards)],
    ['Unassigned shards', number(data.unassigned_shards)],
    ['Index storage', storeSize(data.store_bytes)],
    ['Documents', number(data.documents)],
    ['Deleted documents', number(data.deleted_documents)],
    ['Shard queries', number(data.search_queries)],
    ['Indexing operations', number(data.index_operations)],
  ];
  return <section aria-label="Index operations" className="mt-4 space-y-2 border-t pt-3 dark:border-slate-700">
    <h3 className="text-sm font-semibold">Index operations</h3>
    <p className={muted}>Entire PCP index, including replicas for storage and shard queries. {health[1]}</p>
    <dl className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-950 sm:grid-cols-4">
      <div>
        <dt className={muted}>Index health</dt>
        <dd className={`font-semibold ${health[2]}`}>{health[0]}</dd>
      </div>
      {metrics.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className={muted}>{label}</dt>
        <dd className="font-semibold tabular-nums [overflow-wrap:anywhere]">{value}</dd>
      </div>)}
    </dl>
    <p className={muted}>
      Primary document counts include nested passages. Deleted documents await a merge.
      Shard queries and primary indexing operations accumulate and can reset when shards move.
      {Object.values(data).includes(null) && ' Some measurements are unavailable.'}
    </p>
  </section>;
}

export function SearchIndexStatus() {
  const [expanded, setExpanded] = useState(true);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<SearchStatus | 'error' | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const auth = uiAuthHeaders();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 9000);
    async function load() {
      const response = await fetch('/api/v1/search/status', {
        cache: 'no-store', redirect: 'error', signal: controller.signal, headers: auth,
      });
      const data = await response.json();
      if (!active) return;
      const now = uiAuthHeaders();
      if (auth.Authorization !== now.Authorization || auth['X-PCP-CSRF'] !== now['X-PCP-CSRF'] ||
          [401,403].includes(response.status) || data.code === 'SEARCH_DISABLED') {
        refreshComponentSettings();
        throw new Error();
      }
      if (!response.ok || !data.visible || !data.checked_at) throw new Error();
      setStatus(data);
    }
    const refresh = () => {
      active = false;
      controller.abort();
      setStatus(null);
      if (!document.hidden) setVersion(v => v + 1);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('storage', refresh);
    if (!document.hidden) void load().catch(() => { if (active) setStatus('error'); }).finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [version]);

  const data = status === 'error' ? null : status;
  const label = !status ? 'Checking index…' : data?.state === 'available' ? 'Responding'
    : data?.state === 'unconfigured' ? 'Not configured' : 'Unavailable';
  const indexed = data?.indexed;
  return <section aria-labelledby="search-index-title"
    className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="search-index-title" className="flex items-center gap-2 font-semibold">
          <Database size={17} aria-hidden className="text-sky-700 dark:text-sky-300" />OpenSearch
        </h2>
        <span role="status" className={`flex items-center gap-1.5 text-xs ${indexed
          ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-300'}`}>
          <span className="h-2 w-2 rounded-full bg-current" aria-hidden />{label}
        </span>
      </div>
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Refresh index status" title="Refresh index status" disabled={!status}
          className={button} onClick={() => { setStatus(null); setVersion(v => v + 1); }}>
          <RefreshCw size={15} aria-hidden /><span className="hidden sm:inline">Refresh</span>
        </button>
        <button type="button" className={button} aria-expanded={expanded} aria-controls="index-coverage"
          onClick={() => setExpanded(v => !v)}>
          Coverage <ChevronDown size={15} aria-hidden className={expanded ? 'rotate-180' : ''} />
        </button>
      </div>
    </div>
    <div id="index-coverage" hidden={!expanded}>
      {status === 'error' && <p role="alert" className={muted}>Unable to check index coverage. Refresh to try again.</p>}
      {data && <>
        <dl className="mt-3 grid gap-4 sm:grid-cols-3 sm:gap-6">
          <Coverage label="Indexed sessions" value={indexed?.sessions} total={data.visible.sessions} unit="visible" />
          <Coverage label="Indexed messages" value={indexed?.messages} total={data.visible.messages} unit="recorded" />
          <Coverage label="Embeddings ready" value={indexed?.ready} total={indexed?.sessions} unit="indexed sessions" />
        </dl>
        <div className={`mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t pt-3 dark:border-slate-700 ${muted}`}>
          <p className="max-w-prose">
            {data.limited ? 'Showing your 5,000 newest visible sessions. ' : 'Only sessions you can access are counted. '}
            {indexed ? 'Index counts can lag behind edits. Ready embeddings support related results.'
              : 'Project, task and filter searches still use the database. Session keyword search needs a working index.'}
          </p>
          <time dateTime={data.checked_at}>Checked {new Date(data.checked_at).toLocaleTimeString()}</time>
          {data.dashboards_url && <a href={data.dashboards_url} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sky-700 hover:underline dark:text-sky-300">
            OpenSearch Dashboards <ExternalLink size={13} aria-hidden />
          </a>}
        </div>
        {data.operations && <Operations data={data.operations} />}
      </>}
    </div>
  </section>;
}
