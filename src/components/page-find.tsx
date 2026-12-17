'use client';

import Link from 'next/link';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { markMatches, pageMatches, revealMatch } from '@/lib/page-find';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { scopeLabels, type SearchHit } from '@/lib/search-options';
import { searchUrl } from './session-search';

type Results = {results: SearchHit[]; limited: boolean; enhanced: boolean};
const control = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-slate-800';
const muted = 'text-xs text-slate-600 dark:text-slate-400';

function CatalogMatches({query, close}: {query: string; close: () => void}) {
  const [data, setData] = useState<Results | 'offline' | 'disabled' | null>(null);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const auth = uiAuthHeaders();
    async function load() {
      const response = await fetch('/api/v1/search/quick', {
        method: 'POST', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: {...auth, 'Content-Type': 'application/json'}, body: JSON.stringify({q: query}),
      });
      const body = await response.json();
      if (!active) return;
      const now = uiAuthHeaders();
      if (body.code === 'SEARCH_DISABLED' || [401,403].includes(response.status) ||
          now.Authorization !== auth.Authorization || now['X-PCP-CSRF'] !== auth['X-PCP-CSRF']) {
        setData('disabled');
        refreshComponentSettings();
        return;
      }
      if (!response.ok || !Array.isArray(body.results)) throw new Error();
      setData(body);
    }
    const timer = window.setTimeout(() => {
      void load().catch(() => { if (active) setData('offline'); });
    }, 300);
    const timeout = window.setTimeout(() => controller.abort(), 9000);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [query]);
  if (data === 'disabled') return null;
  return <section aria-label="PCP results" className="border-t p-2 dark:border-slate-700">
    <div className="flex items-center justify-between gap-2 px-1 py-1">
      <h3 className="text-xs font-semibold">PCP results{data && data !== 'offline' && data.enhanced &&
        <span className="ml-2 font-normal text-slate-500 dark:text-slate-400">OpenSearch</span>}</h3>
      <Link prefetch={false} href={searchUrl(query, 'all', 'keyword')} onClick={close}
        className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-300">Search all</Link>
    </div>
    {!data || data === 'offline' || !data.results.length
      ? <p role="status" className={`px-1 pb-1 ${muted}`}>{!data ? 'Searching PCP…'
        : data === 'offline' ? 'Search unavailable. Page find still works.' : 'No matching resources.'}</p>
      : <ul>{data.results.map(hit => <li key={(hit.category ?? 'sessions') + ':' + hit.id}>
        <Link prefetch={false} href={hit.href ?? '/dashboard?session=' + encodeURIComponent(hit.id)} onClick={close}
          className="flex items-center gap-2 rounded-md px-1 py-2.5 text-sm hover:bg-slate-100 dark:hover:bg-slate-800">
          <span className="min-w-0 flex-1 truncate">{hit.title || 'Untitled'}</span>
          <span className={muted}>{scopeLabels[hit.category ?? 'sessions']}</span>
        </Link>
      </li>)}</ul>}
    {data && data !== 'offline' && data.limited && <p className={muted}>Showing a sample. Search all for more results.</p>}
  </section>;
}

const blank = {ranges: [] as Range[], limited: false};

export function PageFind({localOnly}: {localOnly: boolean}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState('');
  const [found, setFound] = useState(blank);
  const [current, setCurrent] = useState(0);
  const query = value.trim();
  const open = Boolean(query);
  const size = found.ranges.length;

  function close() {
    setValue('');
    setCurrent(0);
    setFound(blank);
  }
  function dismiss() {
    close();
    input.current?.focus({preventScroll: true});
  }
  function step(delta: number) {
    if (!size) return;
    const next = (current + delta + size) % size;
    setCurrent(next);
    revealMatch(found.ranges[next], panel.current);
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) { if (!root.current?.contains(event.target as Node)) close(); }
    function hide() { if (document.hidden) close(); }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
    };
  }, [open]);

  useEffect(() => {
    if (!query) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      const found = pageMatches(query);
      setFound(found);
      if (found.ranges[0]) revealMatch(found.ranges[0], panel.current);
    });
    // Dynamic transcript and filter changes can replace text nodes. Ignore
    // the navigation itself so async index results never become local hits.
    const nav = root.current?.closest('nav');
    const observer = new MutationObserver(records => {
      if (records.every(record => nav?.contains(record.target))) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const updated = pageMatches(query);
        setFound(updated);
        setCurrent(i => i < updated.ranges.length ? i : 0);
      }, 150);
    });
    observer.observe(document.body, {subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['hidden', 'open', 'aria-hidden', 'inert']});
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [query]);
  useEffect(() => markMatches(found.ranges, current), [found, current]);

  return <div ref={root} role="search" aria-label="Find on page" className="min-w-0 flex-1 sm:relative md:max-w-sm"
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing && value) {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }}>
    <style>{'::highlight(pcp-find){background:#fde68a;color:#0f172a}::highlight(pcp-current){background:#f97316;color:#0f172a}'}</style>
    <div className="relative flex items-center">
      <Search className="pointer-events-none absolute left-2 text-slate-500 dark:text-slate-400" size={15} aria-hidden />
      <input ref={input} type="text" role="combobox" aria-haspopup="dialog" aria-expanded={open}
        aria-label="Find on page" aria-controls={open ? id : undefined} aria-describedby={id + '-instructions'}
        placeholder={localOnly ? 'Find on page' : 'Find on page or search PCP'} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="next"
        maxLength={500} value={value}
        onChange={event => {
          const next = event.target.value;
          setValue(next);
          if (next.trim() !== query) { setCurrent(0); setFound(blank); }
        }}
        onKeyDown={event => {
          if (!open || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
          if (['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            step(event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey) ? -1 : 1);
          }
        }}
        className="h-10 min-w-0 w-full rounded-md border border-slate-300 bg-white pl-7 pr-1 text-sm text-slate-950 focus:ring-2 focus:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
      <span className="sr-only" id={id + '-instructions'}>Enter finds the next match. Shift and Enter find the previous match. Escape closes find.</span>
    </div>
    {open && <div id={id} ref={panel} role="dialog" aria-label="Find results"
      className="absolute inset-x-2 top-full z-20 mt-1 max-h-[min(45dvh,25rem)] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white text-slate-950 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:inset-x-auto sm:left-0 sm:w-[22rem]">
      <div className="sticky top-0 flex items-center justify-between gap-1 bg-white px-3 py-1.5 dark:bg-slate-900">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold">On this page</h3>
          <p role="status" aria-label="Page matches" className={`tabular-nums ${muted}`}>
            {size ? `${current + 1} of ${size}` : 'No matches'}{found.limited && ' (limited)'}
          </p>
        </div>
        <div className="flex">
          <button type="button" aria-label="Previous match" title="Previous match" className={control}
            disabled={!size} onClick={() => step(-1)}><ArrowUp size={16} aria-hidden /></button>
          <button type="button" aria-label="Next match" title="Next match" className={control}
            disabled={!size} onClick={() => step(1)}><ArrowDown size={16} aria-hidden /></button>
          <button type="button" aria-label="Close find" title="Close find" className={control}
            onClick={dismiss}><X size={16} aria-hidden /></button>
        </div>
      </div>
      {!localOnly && <CatalogMatches key={query} query={query} close={close} />}
    </div>}
  </div>;
}
