'use client';

import { useMemo, useState } from 'react';
import {
  Check, ChevronDown, CircleAlert, Columns3, History, LayoutList, Search, ShieldCheck, X,
} from 'lucide-react';
import type { DemoDocument, Visual } from '@/lib/artifact-preview';
import { isolatedHtml } from '@/lib/isolated-html';
import styles from './artifact-preview.module.css';

type View = DemoDocument['views'][number];
type Row = View['rows'][number];
const icons = {table: LayoutList, timeline: History, board: Columns3};
const groups = (rows: Row[]) => Array.from(new Set(rows.map(row => row.group)));

function Status({row}: {row: Row}) {
  return <span className={styles.status} data-tone={row.tone}>
    {row.tone === 'success' ? <Check size={13} aria-hidden /> :
      row.tone === 'attention' ? <CircleAlert size={13} aria-hidden /> : <i />}
    <bdi>{row.status}</bdi>
  </span>;
}

function Entry({row, layout}: {row: Row; layout: View['layout']}) {
  return <details className={styles.entry} data-tone={row.tone}>
    <summary>
      <span className={styles.subject}>
        <strong dir="auto">{row.title}</strong>
        <span dir="auto">{row.subtitle}</span>
      </span>
      {layout !== 'board' && <bdi className={styles.group}>{row.group}</bdi>}
      <Status row={row} />
      <ChevronDown aria-hidden size={16} />
    </summary>
    <dl>
      {row.details.map(({label,value},i) => <div key={i}>
        <dt dir="auto">{label}</dt><dd dir="auto">{value}</dd>
      </div>)}
    </dl>
  </details>;
}

function Workspace({view}: {view: View}) {
  const [query, filter] = useState('');
  const [status, choose] = useState('');
  const term = query.trim().toLowerCase();
  const rows = view.rows.filter(row => (!status || status === row.status) &&
    [row.title,row.subtitle,row.group,row.status,...row.details.flatMap(d => [d.label,d.value])]
      .some(text => text.toLowerCase().includes(term)));
  const statuses = Array.from(new Set(view.rows.map(row => row.status)));
  const entries = (items: Row[]) => items.map(row =>
    <Entry key={view.rows.indexOf(row)} row={row} layout={view.layout} />);
  return <div className={styles.workspace}>
    <div className={styles.toolbar}>
      <label>
        <Search size={16} aria-hidden />
        <input type="search" autoComplete="off" aria-label="Filter demo" placeholder="Search sample data" value={query}
          onChange={e => filter(e.target.value)} />
      </label>
      <select aria-label={'Filter by ' + view.columns[2]} value={status} onChange={e => choose(e.target.value)}>
        <option value="">{view.columns[2]} · All</option>
        {statuses.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <span aria-live="polite">{rows.length} of {view.rows.length}</span>
      {(query || status) && <button type="button" onClick={() => {filter(''); choose('');}} aria-label="Clear demo filters">
        <X size={15} aria-hidden /> Clear
      </button>}
    </div>
    {!rows.length ? <p role="status" className={styles.empty}>No matching examples. Clear the filters to see all rows.</p>
      : view.layout === 'board'
        ? <div className={styles.board}>
          {groups(rows).map(group => {
            const list = rows.filter(row => row.group === group);
            return <section key={group}>
              <h4><bdi>{group}</bdi><span>{list.length}</span></h4>
              {entries(list)}
            </section>;
          })}
        </div>
        : <div className={view.layout === 'timeline' ? styles.timeline : styles.table}>
          <div className={styles.columns}>{view.columns.map((label,i) => <span key={i}>{label}</span>)}</div>
          {entries(rows)}
        </div>}
  </div>;
}

function DemoPage({page}: {page: DemoDocument}) {
  const [active, select] = useState(0);
  return <section aria-label="Interactive demo" className={styles.page}>
    <header>
      <h3 dir="auto">{page.title}</h3>
      <span className={styles.sample}>Sample data</span>
    </header>
    <div role="group" aria-label="Demo views" className={styles.tabs}>
      {page.views.map(({label,layout},i) => {
        const Icon = icons[layout];
        return <button type="button" key={label} aria-pressed={active === i} onClick={() => select(i)}>
          <Icon size={16} aria-hidden /><bdi>{label}</bdi>
        </button>;
      })}
    </div>
    <Workspace key={active} view={page.views[active]} />
  </section>;
}

function IsolatedPage({html, small}: {html: string; small?: boolean}) {
  const srcDoc = useMemo(() => isolatedHtml(html), [html]);
  if (!srcDoc) return <p className={styles.empty} role="status">
    Artifacts can’t preview this HTML. Check the supported elements and size limits.
  </p>;
  return <div className={styles.frame} data-small={small || undefined}>
    {!small && <p><ShieldCheck size={16} aria-hidden /> Isolated HTML · Scripts and network access are off</p>}
    <iframe sandbox="" referrerPolicy="no-referrer" title="Isolated HTML preview" srcDoc={srcDoc}
      tabIndex={small ? -1 : 0} />
  </div>;
}

export function ArtifactPreview({visual}: {visual: Visual}) {
  return visual.kind === 'demo' ? <DemoPage page={visual.page} /> : <IsolatedPage html={visual.html} />;
}

// A compact rendering of the pinned first page. No nested controls inside
// the option button and no project, transcript or workspace reads.
export function DemoThumbnail({page}: {page: DemoDocument}) {
  const first = page.views[0];
  const board = first.layout === 'board';
  const rows = board ? groups(first.rows).slice(0,3).map(g => first.rows.find(row => row.group === g)!)
    : first.rows.slice(0,3);
  const Icon = icons[first.layout];
  return <span aria-hidden className={styles.thumbnail} data-layout={first.layout}>
    <span className={styles.miniHead}>
      <Icon size={16} /><strong>{page.title}</strong><span>{first.label}</span>
    </span>
    <span className={styles.miniRows}>
      {rows.map((row,i) => <span key={i} data-tone={row.tone}>
        {board && <b>{row.group}</b>}
        <strong>{row.title}</strong>
        {!board && <small>{row.group}</small>}
        <Status row={row} />
      </span>)}
    </span>
  </span>;
}

export function HtmlThumbnail({html}: {html: string}) {
  return <div aria-hidden className="pointer-events-none" ref={node => node?.setAttribute('inert','')}>
    <IsolatedPage html={html} small />
  </div>;
}
