'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BarChart3, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import type { Timeline } from '@/lib/stats/timeline.mjs';
import { clock, duration, type Entry, type Spotlight } from './stats-display';
import { TokenBreakdown } from './stats-detail';
import { StatsTable } from './stats-table';
import styles from './session-stats.module.css';

const action = 'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800';
const field = 'h-8 min-w-0 rounded-md border border-slate-300 bg-white px-1.5 text-xs dark:border-slate-700 dark:bg-slate-900';
const quiet = 'text-slate-600 dark:text-slate-400';
const pageSize = 100;
const initialSize = 54;
const empty: Entry[] = [];

function Summary({ timeline }: { timeline: Timeline }) {
  const t = timeline;
  return <details className="group px-3 py-1.5 text-xs">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
      <span><span className={quiet}>Elapsed</span> <strong>{duration(t.elapsedMs)}</strong></span>
      <span><span className={quiet}>Active</span> <strong>{duration(t.activeMs)}</strong></span>
      <span><span className={quiet}>Tokens</span> <strong>{t.usage.total?.toLocaleString() ?? '—'}</strong></span>
      <span className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 ${quiet}`}>
        <span>{t.rounds} {t.rounds === 1 ? 'turn' : 'turns'}</span> ·
        <span>{t.messages} {t.messages === 1 ? 'message' : 'messages'}</span> ·
        <span>{t.models} {t.models === 1 ? 'request' : 'requests'}</span> ·
        <span>{t.tools} {t.tools === 1 ? 'tool' : 'tools'}</span>
      </span>
      <ChevronDown size={14} aria-hidden="true" className="ml-auto shrink-0 group-open:rotate-180" />
    </summary>
    <div className={`mt-1.5 space-y-1 text-xs leading-5 ${quiet}`}>
      <p>Select a row to see the operation at its message. Use the chart button beside a message to find its row. Press ↑ or ↓ to move between rows and Enter to select.</p>
      <p>Begin {clock(t.startMs, true)} · End {clock(t.endMs, true)} (local time)</p>
      <TokenBreakdown usage={t.usage} />
      <p>Tokens cover {t.measured} measured {t.measured === 1 ? 'event' : 'events'}. Cached tokens are part of input. Reasoning tokens are part of output.</p>
      <p>Elapsed includes idle time. Active counts overlapping time in measured turns once. A diamond marks a timestamp. A dash means unavailable.</p>
    </div>
  </details>;
}

type Props = {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  busy: boolean;
  timeline?: Timeline;
  entries?: Entry[];
  spotlight: Spotlight | null;
  notice: string;
  error: string;
  refresh: () => void;
  choose: (key: string | null) => void;
};

export function SessionStats({ open, onOpenChange, busy, timeline, entries = empty, spotlight, notice, error, refresh, choose }: Props) {
  const body = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const [size, setSize] = useState(initialSize);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [turn, setTurn] = useState('all');
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return entries.filter(({ row, detail }) =>
      (kind === 'all' || row.kind === kind) && (turn === 'all' || String(row.round) === turn) &&
      (!term || (detail + ' ' + row.kind + ' ' + row.state).toLowerCase().includes(term)));
  }, [entries, kind, query, turn]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const start = current * pageSize;
  const turns = useMemo(() => Array.from({ length: timeline?.rounds ?? 0 }, (_, i) =>
    <option key={i + 1} value={i + 1}>Turn {i + 1}</option>), [timeline?.rounds]);

  function reset() {
    setQuery('');
    setKind('all');
    setTurn('all');
    setPage(0);
    choose(null);
    scrollTop.current = 0;
    scroller.current?.scrollTo(0, 0);
  }
  function close() {
    onOpenChange(false);
    toggle.current?.focus({ preventScroll: true });
  }
  function resize(percent: number) { setSize(Math.min(78, Math.max(30, Math.round(percent)))); }
  function go(next: number) {
    setPage(next);
    scrollTop.current = 0;
    scroller.current?.scrollTo(0, 0);
  }

  useEffect(() => {
    if (!timeline || busy || !scroller.current) return;
    scroller.current.scrollTop = scrollTop.current;
  }, [timeline, busy]);

  // A transcript jump always reveals its target, even across filters or pages.
  useEffect(() => {
    if (!spotlight?.fromMessage) return;
    const index = entries.indexOf(spotlight.entry);
    if (index < 0) return;
    setKind('all');
    setQuery('');
    setTurn('all');
    setPage(Math.floor(index / pageSize));
  }, [spotlight, entries]);
  useEffect(() => {
    if (!spotlight?.fromMessage) return;
    const frame = window.requestAnimationFrame(() => {
      selected.current?.focus({ preventScroll: true });
      selected.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [spotlight, current, filtered]);

  return <section aria-label={open ? 'Session stats panel' : undefined}
    style={open ? { height: `clamp(9rem, ${size}%, max(9rem, 100% - 7rem))` } : undefined}
    className="flex min-w-0 shrink-0 flex-col border-t border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); close(); }
    }}>
    {open && <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label="Resize session stats"
      aria-valuemin={30} aria-valuemax={78} aria-valuenow={size} aria-valuetext={`${size}%`}
      title="Drag or press ↑ and ↓ to resize. Double-click to reset."
      className="group flex h-2.5 shrink-0 touch-none cursor-row-resize items-center justify-center bg-slate-50 hover:bg-sky-100 dark:bg-slate-900 dark:hover:bg-sky-950"
      onDoubleClick={() => setSize(initialSize)}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const parent = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
        if (parent?.height) resize(100 * (parent.bottom - event.clientY) / parent.height);
      }}
      onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        resize(event.key === 'Home' ? 30 : event.key === 'End' ? 78 : size + (event.key === 'ArrowUp' ? 4 : -4));
      }}>
      <span className="h-0.5 w-12 rounded bg-slate-400 group-hover:bg-sky-600" />
    </div>}
    <div className="flex shrink-0 items-center justify-between gap-1 border-b border-slate-100 px-2 dark:border-slate-800">
      <button type="button" ref={toggle} aria-expanded={open} aria-controls={open ? body : undefined} aria-label="Session stats"
        className="inline-flex min-h-10 items-center gap-2 rounded px-1 text-sm font-semibold text-sky-800 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-slate-900"
        onClick={() => open ? close() : onOpenChange(true)}>
        <BarChart3 size={17} aria-hidden /> Session stats
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
      </button>
      {open && <div className="flex items-center gap-0.5">
        <button type="button" className={action} onClick={reset} aria-label="Reset stats filters" title="Reset stats filters">
          <RotateCcw size={15} aria-hidden />
        </button>
        <button type="button" className={action} disabled={busy} onClick={refresh} aria-label="Refresh session stats" title="Refresh session stats">
          <RefreshCw size={15} aria-hidden className={busy ? 'animate-spin' : ''} />
        </button>
        <button type="button" className={action} onClick={close} aria-label="Close session stats" title="Close session stats (Escape)">
          <X size={16} aria-hidden />
        </button>
      </div>}
    </div>
    {open && <div id={body} ref={scroller} className={`${styles.dock} min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain`}
      onScroll={event => { if (timeline && !busy) scrollTop.current = event.currentTarget.scrollTop; }}>
      {error ? <p role="alert" className="px-3 py-2 text-sm text-amber-800 dark:text-amber-300">{error}</p>
        : busy || !timeline ? <p role="status" className={`p-3 text-sm ${quiet}`}>Loading session stats…</p>
        : <>
          <Summary timeline={timeline} />
          {notice && <p className={`px-3 pb-1 text-xs ${quiet}`} role="status">{notice}</p>}
          <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2">
            <div className="relative min-w-0 flex-[1_1_5rem]">
              <Search size={14} aria-hidden className="pointer-events-none absolute left-2 top-2 text-slate-400" />
              <input type="search" className={`${field} w-full pl-7`} value={query} maxLength={150} aria-label="Filter session stats"
                placeholder="Filter events" onChange={event => { setQuery(event.target.value); setPage(0); choose(null); }} />
            </div>
            <select aria-label="Event kind" value={kind} className={`${field} max-w-[32%]`}
              onChange={event => { setKind(event.target.value); setPage(0); choose(null); }}>
              <option value="all">All kinds</option><option value="round">Turns</option>
              <option value="message">Messages</option><option value="model">Model requests</option><option value="tool">Tools</option>
            </select>
            <select aria-label="Turn" value={turn} className={`${field} max-w-[32%]`}
              onChange={event => { setTurn(event.target.value); setPage(0); choose(null); }}>
              <option value="all">All turns</option>{turns}
            </select>
            {pages > 1 && <div className="ml-auto flex items-center text-xs tabular-nums">
              <button type="button" className={action} disabled={!current} onClick={() => go(current - 1)} aria-label="Previous stats page">
                <ChevronLeft size={16} aria-hidden />
              </button>
              <span aria-live="polite">{start + 1}–{Math.min(start + pageSize, filtered.length)} of {filtered.length}</span>
              <button type="button" className={action} disabled={current + 1 >= pages} onClick={() => go(current + 1)} aria-label="Next stats page">
                <ChevronRight size={16} aria-hidden />
              </button>
            </div>}
          </div>
          {filtered.length
            ? <StatsTable timeline={timeline} entries={filtered.slice(start, start + pageSize)}
              target={selected} selected={spotlight?.entry.row.key} choose={choose} />
            : <p role="status" className={`p-3 text-sm ${quiet}`}>
              {entries.length ? 'No events match these filters.' : 'No messages recorded yet.'}
            </p>}
        </>}
    </div>}
  </section>;
}
