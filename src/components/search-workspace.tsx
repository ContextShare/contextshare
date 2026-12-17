'use client';
import Link from 'next/link';
import { Monitor, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings, useComponentSettingsState } from '@/lib/use-component-settings';
import { keywordPattern, scopeLabels, searchScopes, type SearchHit, type SearchMode, type SearchResults, type SearchScope } from '@/lib/search-options';
import { searchUrl, SessionSearch } from './session-search';
import { parseSearch, type SearchQuery } from '@/lib/search-query';

function Highlight({ text, pattern }: { text: string; pattern: RegExp }) {
  return <>{text.split(pattern).map((part, i) => i % 2
    ? <mark key={i} className="rounded-sm bg-amber-200 text-slate-950 dark:bg-amber-300">{part}</mark> : part)}</>;
}

function ResultSection({ section, hits, pattern }: { section: Exclude<SearchScope, 'all'>; hits: SearchHit[]; pattern: RegExp }) {
  return <section aria-label={scopeLabels[section]} className="rounded-lg border bg-white dark:border-slate-700 dark:bg-slate-900">
    <h2 className="border-b px-4 py-3 font-semibold dark:border-slate-700">{scopeLabels[section]} <span className="text-xs font-normal text-slate-500">{hits.length} shown</span></h2>
    {hits.length === 0 ? <p className="p-4 text-sm text-slate-500">No matches.</p> : <ul className="divide-y dark:divide-slate-700">
      {hits.map(hit => <li key={hit.id} className="break-words px-4 py-3">
        <Link className="font-medium text-sky-700 hover:underline dark:text-sky-300" prefetch={false} href={hit.href ?? (section === 'sessions'
          ? `/dashboard?session=${encodeURIComponent(hit.id)}` : `/${section}/${encodeURIComponent(hit.id)}`)}>
          <Highlight text={hit.title} pattern={pattern} />
        </Link>
        {hit.device && <span className="ml-2 inline-flex max-w-full items-center gap-1 align-middle text-xs text-slate-500 dark:text-slate-400">
          <Monitor size={13} className="shrink-0" /><span className="truncate">{hit.device}</span></span>}
        {hit.snippet && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300"><Highlight text={hit.snippet} pattern={pattern} /></p>}
      </li>)}
    </ul>}
  </section>;
}

type SearchProps = { q: string; scope: SearchScope; mode: SearchMode };

export function SearchWorkspace(props: SearchProps) {
  const { settings, failed } = useComponentSettingsState();
  const [anonymous, setAnonymous] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const check = () => setVisible(!document.hidden);
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  useEffect(() => {
    if (settings || failed) return;
    const auth = uiAuthHeaders();
    setAnonymous(!auth.Authorization && !auth['X-PCP-CSRF']);
  }, [settings, failed]);

  // A preference change invalidates the current results and any pending suggestions.
  if (settings) {
    const enabled = settings.components.filter(item => item.enabled).map(item => item.id);
    const enhanced = enabled.includes('contextsearch');
    const scopes = searchScopes.filter(s => {
      if (s === 'approvals') return settings.editable && enabled.includes('contextapproval');
      if (s === 'stats') return settings.editable && enabled.includes('contextstats');
      if (s === 'artifacts') return enabled.includes('contextartifacts');
      if (s === 'rules') return settings.editable && enabled.includes('contextrules');
      return true;
    });
    return <ActiveSearch key={enabled.join(',')} {...props} mode={enhanced ? props.mode : 'keyword'}
      visible={visible} enhanced={enhanced} scopes={scopes} />;
  }
  return <div className="space-y-4 px-4 py-8 sm:px-6">
    <h1 className="text-2xl font-semibold">Search PCP</h1>
    {failed ? <p role="alert">Search is unavailable.{' '}
      <button type="button" className="underline" onClick={refreshComponentSettings}>Retry</button></p>
    : anonymous ? <Link className="underline" href="/login?next=/search">Sign in to search</Link>
    : <p role="status">Loading search…</p>}
  </div>;
}

function ActiveSearch({ q, scope, mode, visible, enhanced, scopes }: SearchProps & {
  visible: boolean; enhanced: boolean; scopes: SearchScope[];
}) {
  const [data, setData] = useState<SearchResults | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  let parsed: SearchQuery | undefined;
  let syntaxError: string | undefined;
  if (q && q.length <= 500) {
    try { parsed = parseSearch(q); } catch (err) { syntaxError = (err as Error).message; }
  }
  const valid = !!parsed;
  useEffect(() => {
    if (!visible) { setData(null); setError(''); return; }
    if (!valid) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/v1/search', { method: 'POST', cache: 'no-store', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() }, body: JSON.stringify({ q, scope, mode }) });
        const body = await response.json();
        if (body.code === 'SEARCH_DISABLED' || [401,403].includes(response.status)) refreshComponentSettings();
        // A scoped 503 still contains usable sibling counts and retry details.
        if (!response.ok && !(response.status === 503 && body.counts)) throw new Error(body.error || 'Unable to load search results.');
        if (!controller.signal.aborted) setData(body);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Unable to load search results.');
      }
    }
    void load();
    return () => controller.abort();
  }, [q, scope, mode, valid, retry, visible]);
  const alert = error || Object.values(data?.categoryErrors ?? {}).join(' ');
  const pattern = (indexedWords = false) => new RegExp(`(${parsed?.text ? keywordPattern(parsed.text, indexedWords) : '(?!)'})`, 'iu');
  const linkClass = (active: boolean) => `block rounded-md px-3 py-2 text-sm ${active ? 'bg-sky-100 font-semibold text-sky-900 dark:bg-sky-950 dark:text-sky-200' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`;
  return <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
    <h1 className="text-2xl font-semibold">Search PCP</h1>
    <SessionSearch query={q} scope={scope} mode={mode} showFilters />
    {!!parsed?.filters.length && <div aria-label="Active filters" className="flex flex-wrap gap-2">
      {parsed.filters.map(({ start, end }) => {
        const label = q.slice(start, end);
        const next = [q.slice(0, start).trim(), q.slice(end).trim()].filter(Boolean).join(' ');
        return <Link key={start} href={searchUrl(next, scope, mode)} aria-label={`Remove ${label}`} title={`Remove ${label}`}
          className="inline-flex max-w-full items-center gap-1 rounded-md bg-sky-100 px-2 py-1 text-xs text-sky-900 hover:bg-sky-200 dark:bg-sky-950 dark:text-sky-200">
          <span className="truncate">{label}</span><X size={14} className="shrink-0" />
        </Link>;
      })}
    </div>}
    <div className="grid gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <nav aria-label="Search scope"><h2 className="mb-2 text-sm font-semibold">Search in</h2>
          <div className="flex gap-1 overflow-x-auto pb-1 md:block">
          {scopes.filter(s => !data || data.counts[s] !== undefined).map(s => <Link key={s} href={searchUrl(q, s, mode)}
            aria-current={s === scope ? 'page' : undefined} className={linkClass(s === scope) + " shrink-0 whitespace-nowrap"}><span className="flex items-center justify-between gap-2">
              {scopeLabels[s]}{valid && data && <span className="ml-auto inline-flex min-w-6 shrink-0 justify-center rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-700 dark:bg-slate-700 dark:text-slate-200">{data.counts[s] ?? 'Unavailable'}</span>}
            </span></Link>)}
          </div>
        </nav>
        {enhanced && (scope === 'all' || scope === 'sessions') && <nav aria-label="Session matching"><h2 className="mb-2 text-sm font-semibold">Session matching</h2>
          {(['keyword', 'hybrid'] as const).map(m => <Link key={m} href={searchUrl(q, scope, m)} aria-current={m === mode ? 'true' : undefined}
            className={linkClass(m === mode)}>{m === 'keyword' ? 'Keywords only' : 'Include related sessions'}</Link>)}
        </nav>}
      </aside>
      <div className="min-w-0 space-y-4">
        {!valid ? <p role="status">{syntaxError || (q ? 'Use at most 500 characters.' : 'Enter a keyword or choose a filter.')}</p> : <>
          <p role="status" className="break-words text-sm text-slate-600 dark:text-slate-300">{!data && !error ? 'Searching…'
            : data?.counts[scope] === 0 ? 'No matches.' : parsed?.text ? `Results for “${parsed.text}”` : 'Filtered results'}</p>
          {alert && <p role="alert" className="rounded-md border p-3 text-sm">{alert} <button className="underline" onClick={() => { setError(''); setData(null); setRetry(n => n + 1); }}>Try again</button></p>}
          {data && data.counts[scope] === undefined && <p role="status">That resource is unavailable. <Link
            className="underline" href={searchUrl(q, 'all', mode)}>Search all</Link></p>}
          {data && scopes.map(section => {
            if (section === 'all') return null;
            const hits = section === 'sessions' ? data.results : data[section];
            return hits?.length ? <ResultSection key={section} section={section} hits={hits} pattern={pattern(section === 'sessions')} /> : null;
          })}
          {mode === 'hybrid' && parsed?.text && data?.results && !data.semantic && <p className="text-sm text-slate-500">Only keyword results are available for this search.</p>}
        </>}
      </div>
    </div>
  </div>;
}
