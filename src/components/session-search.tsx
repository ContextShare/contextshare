'use client';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { useRouter } from 'next/navigation';
import { Folder, ListChecks, Monitor, Plus, Search } from 'lucide-react';
import { filterKeys, pendingFilter, type FilterKey } from '@/lib/search-query';
import type { SearchMode, SearchScope } from '@/lib/search-options';

export function searchUrl(q: string, scope: SearchScope, mode: SearchMode) {
  const params = new URLSearchParams({ q });
  if (scope !== 'all') params.set('scope', scope);
  if (mode !== 'keyword') params.set('mode', mode);
  return `/search?${params}`;
}

type Suggestion = { text: string; count: number } | { text: string; filter: FilterKey; value: string };
const icons = { project: Folder, task: ListChecks, device: Monitor };

type SearchProps = {
  query?: string; scope?: SearchScope; mode?: SearchMode; label?: string; onQueryChange?: (q: string) => void; showFilters?: boolean; compact?: boolean;
};

export function SessionSearch(props: SearchProps) {
  const enabled = useComponentEnabled('contextsearch');
  if (enabled) return <ActiveSearch {...props} />;
  // The dashboard can still filter the already loaded titles locally.
  if (!props.onQueryChange) return null;
  return <input type="search" value={props.query ?? ''} maxLength={500}
    aria-label={props.label} placeholder={props.label} autoComplete="off"
    onChange={event => props.onQueryChange?.(event.target.value)}
    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />;
}

function ActiveSearch({ query = '', scope = 'all', mode = 'keyword', label = 'Search PCP', onQueryChange, showFilters, compact }: SearchProps) {
  const router = useRouter();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(query);
  const [enabled, setEnabled] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const open = enabled && suggestions.length > 0;

  useEffect(() => {
    const q = value.trimStart();
    if (!enabled || !q) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch('/api/v1/search/suggestions', {
          method: 'POST', cache: 'no-store', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() },
          body: JSON.stringify({ q, scope }),
        });
        if (!response.ok) return;
        const { suggestions: items } = await response.json() as { suggestions: Suggestion[] };
        if (!controller.signal.aborted && Array.isArray(items)) setSuggestions(items);
      } catch {
        // Completions are optional; a failed or cancelled request must not block search.
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [value, scope, enabled]);

  useEffect(() => {
    if (open && active >= 0) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function dismiss() {
    setEnabled(false);
    setActive(-1);
    setSuggestions([]);
  }

  function navigate(text: string) {
    const q = text.trim();
    if (!q) return;
    dismiss();
    setValue(q);
    router.push(searchUrl(q, scope, mode));
  }

  function edit(text: string) {
    setValue(text);
    onQueryChange?.(text);
    setActive(-1);
    setSuggestions([]);
    setEnabled(true);
  }

  function choose(item: Suggestion) {
    if ('filter' in item) {
      edit(item.text.length < 500 ? item.text + ' ' : item.text);
      input.current?.focus();
    } else navigate(item.text);
  }

  function addFilter(key: FilterKey) {
    const pending = pendingFilter(value);
    const stem = pending?.prefix === '' ? pending.stem : value.trim();
    edit(`${stem ? stem + ' ' : ''}${key}:`);
    input.current?.focus();
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      if (enabled) { event.preventDefault(); dismiss(); }
      return;
    }
    const last = suggestions.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open) { setEnabled(true); return; }
      event.preventDefault();
      setActive(event.key === 'ArrowDown' ? (active >= last ? 0 : active + 1) : (active <= 0 ? last : active - 1));
    } else if (open && event.key === 'Tab') {
      const next = event.shiftKey ? (active < 0 ? last : active - 1) : active + 1;
      if (next < 0 || next > last) return; // Native Tab leaves the input; blur closes the list.
      event.preventDefault();
      setActive(next);
    } else if (open && event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      choose(suggestions[active]);
    }
  }

  return <form role="search" action="/search" className="min-w-0 flex-1" onSubmit={event => {
    event.preventDefault();
    navigate(value);
  }}>
    {scope !== 'all' && <input type="hidden" name="scope" value={scope} />}
    {mode !== 'keyword' && <input type="hidden" name="mode" value={mode} />}
    <div className="relative flex items-center">
    <input ref={input} name="q" type="search" role="combobox" value={value} autoComplete="off" required maxLength={500}
      aria-label={label} placeholder={compact ? 'Search' : onQueryChange ? label : 'Search PCP or filter by project:, task:, device:'} aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
      aria-describedby={`${listId}-help`} onFocus={() => setEnabled(true)} onBlur={dismiss} onKeyDown={handleKey}
      onChange={event => edit(event.target.value)}
      className={`w-full rounded-md border border-slate-300 bg-white py-2 dark:border-slate-700 dark:bg-slate-900 ${
        compact ? 'h-10 pl-1.5 pr-7 text-xs min-[375px]:pl-3 min-[375px]:pr-9 min-[375px]:text-sm' : 'pl-3 pr-9 text-sm'
      }`} />
    <span id={`${listId}-help`} className="sr-only">Use the arrow keys or Tab and Shift+Tab to browse suggestions. Enter searches; Escape closes suggestions.</span>
    <button type="submit" aria-label="Submit search" className={`absolute inset-y-0 right-0 ${compact ? 'px-1.5 min-[375px]:px-3' : 'px-3'}`}><Search size={16} /></button>
    {open && <ul ref={listRef} id={listId} role="listbox" aria-label="Search suggestions"
      className={`absolute right-0 top-full z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-slate-300 bg-white py-1 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900 ${compact ? 'min-w-[min(15rem,60vw)]' : ''}`}>
      {suggestions.map((item, i) => <li key={item.text} id={`${listId}-${i}`} role="option" aria-selected={active === i}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}
        className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-2 ${active === i ? 'bg-sky-100 dark:bg-sky-950' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
        <span className="min-w-0 break-words">{'filter' in item ? item.value : item.text}</span>
        <span className="shrink-0 rounded-full bg-slate-100 px-2 text-xs tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {'filter' in item ? item.filter : <>{item.count}<span className="sr-only"> {item.count === 1 ? 'match' : 'matches'}</span></>}</span>
      </li>)}
    </ul>}
    </div>
    {showFilters && <div className="mt-2 flex flex-wrap gap-2">
      {filterKeys.map(key => {
        const Icon = icons[key];
        return <button type="button" key={key} onClick={() => addFilter(key)} disabled={value.length + key.length + 2 > 500}
          aria-label={`Add ${key} filter`} title={`Add ${key}:`}
          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium capitalize hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800">
          <Icon size={14} />{key}<Plus size={13} />
        </button>;
      })}
    </div>}
  </form>;
}
