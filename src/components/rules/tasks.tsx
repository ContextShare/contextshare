'use client';

import { Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, ChevronDown, ChevronRight, FileText, Folder, RotateCw, Search, X } from 'lucide-react';
import { linkedTaskPath, taskForest, type RuleTask, type TaskNode } from '@/lib/rules/task-forest';
import { Prompt } from './prompt';
import { useRules } from './use-rules';

const card = 'min-w-0 rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900';
const muted = 'text-sm text-slate-600 dark:text-slate-300';
const button = 'inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 dark:hover:bg-slate-800';
const row = 'flex min-h-11 w-full items-start gap-2 rounded-md px-2 py-2.5 text-left text-sm leading-6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500';
const normal = ' hover:bg-slate-100 dark:hover:bg-slate-800';

type Controls = {
  selected?: string;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  choose: (task: RuleTask, button: HTMLButtonElement) => void;
};

// Native disclosure buttons and nested lists keep the full hierarchy in
// keyboard order. A folder is only a disclosure, never a substitute for the
// prompt belonging to the task that has children.
function Branch({ node, controls, depth = 0 }: { node: TaskNode; controls: Controls; depth?: number }) {
  const group = useId();
  const { task, children } = node;
  const selected = task.id === controls.selected;
  const open = !controls.collapsed.has(task.id);
  const title = task.title || task.id;
  const leaf = node.matches && <li>
    <button type="button" aria-pressed={selected} aria-label={'View prompt for ' + title}
      className={row + (selected
        ? ' bg-sky-100 font-medium text-sky-900 dark:bg-sky-900/60 dark:text-sky-100'
        : normal)}
      onClick={event => controls.choose(task, event.currentTarget)}>
      <FileText size={16} aria-hidden className="mt-1 shrink-0" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children.length ? 'This task’s prompt' : title}</span>
      {task.completed && <CheckCircle2 size={16} className="mt-1 shrink-0 text-emerald-600" aria-label="Completed" />}
    </button>
  </li>;
  if (!children.length) return leaf;
  return <li>
    <button type="button" className={row + normal + ' font-medium'} aria-expanded={open} aria-controls={group}
      onClick={() => controls.toggle(task.id)} aria-label={(open ? 'Collapse ' : 'Expand ') + title}>
      {open ? <ChevronDown size={16} aria-hidden className="mt-1 shrink-0" />
        : <ChevronRight size={16} aria-hidden className="mt-1 shrink-0" />}
      <Folder size={16} aria-hidden className="mt-1 shrink-0 text-sky-700 dark:text-sky-300" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
    </button>
    <ul id={group} hidden={!open} className={depth < 6 ? 'ml-3 border-l border-slate-200 pl-1 dark:border-slate-700' : ''}>
      {open && <>{leaf}{children.map(child => <Branch key={child.task.id} node={child} controls={controls} depth={depth + 1} />)}</>}
    </ul>
  </li>;
}

export function TaskRules() {
  return <Suspense fallback={<p role="status" className={card + ' p-5'}>Loading your task tree…</p>}>
    <TaskExplorer />
  </Suspense>;
}

function TaskExplorer() {
  const query = useSearchParams();
  const { state, refresh } = useRules<{ tasks: RuleTask[] }>('/api/v1/rules/tasks');
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [selection, setSelection] = useState<{ id: string; attempt: number }>();
  const chosen = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const pane = useRef<HTMLElement>(null);
  const tree = useRef<HTMLUListElement>(null);
  const appliedLink = useRef<string>();
  const reveal = useRef(false);
  const tasks = state.status === 'ready' ? state.data.tasks : undefined;
  const nodes = useMemo(() => taskForest(tasks ?? [], filter), [tasks, filter]);
  const selected = tasks?.find(task => task.id === selection?.id);

  useEffect(() => {
    const ids = query.getAll('task_id');
    const key = JSON.stringify(ids);
    // Refresh, closing a prompt and manual navigation must not replay a URL.
    if (!tasks || appliedLink.current === key) return;
    appliedLink.current = key;
    const path = linkedTaskPath(tasks, ids);
    if (!path) {
      setSelection(undefined);
      return;
    }
    setFilter('');
    setCollapsed(previous => {
      const next = new Set(previous);
      for (const id of path) next.delete(id);
      return next;
    });
    reveal.current = true;
    setSelection(previous => ({id: path[0], attempt: (previous?.attempt ?? 0) + 1}));
  }, [query, tasks]);

  useEffect(() => {
    if (!selection || !reveal.current) return;
    const leaf = tree.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!leaf) return;
    reveal.current = false;
    chosen.current = leaf;
    leaf.scrollIntoView({block: 'nearest'});
    if (window.matchMedia('(max-width: 1023px)').matches) {
      pane.current?.focus({preventScroll: true});
      pane.current?.scrollIntoView({block: 'start'});
    }
  }, [selection]);

  function back() {
    setSelection(undefined);
    const target = chosen.current?.isConnected ? chosen.current : search.current;
    target?.focus();
  }
  const controls: Controls = {
    selected: selected?.id,
    collapsed,
    toggle: id => setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    }),
    choose(task, target) {
      chosen.current = target;
      setSelection(previous => ({ id: task.id, attempt: (previous?.attempt ?? 0) + 1 }));
      if (window.matchMedia('(max-width: 1023px)').matches) {
        window.requestAnimationFrame(() => {
          pane.current?.focus({ preventScroll: true });
          pane.current?.scrollIntoView({ block: 'start' });
        });
      }
    },
  };
  function changeFilter(value: string) {
    setFilter(value);
    setCollapsed(new Set());
  }

  if (state.status === 'loading') return <p role="status" className={card + ' p-5'}>Loading your task tree…</p>;
  if (!tasks) return <div role="alert" className={card + ' flex flex-wrap items-center justify-between gap-2 p-4'}>
    <p className={muted}>{state.status === 'denied' ? 'Your account no longer has access to task prompts.'
      : 'The Rules service could not load your task tree.'}</p>
    <button onClick={refresh} className={button} type="button">Retry tasks</button>
  </div>;

  return <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,0.83fr)_minmax(0,1.5fr)]"
    onKeyDown={event => { if (event.key === 'Escape' && selected) back(); }}>
    <section aria-labelledby="rule-tasks" className={card}>
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <h2 id="rule-tasks" className="flex items-center gap-2 font-semibold">
          Task tree <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs tabular-nums dark:bg-slate-800">{tasks.length}</span>
        </h2>
        <button type="button" className={button} aria-label="Refresh tasks and prompt" onClick={refresh}>
          <RotateCw size={15} aria-hidden />Refresh
        </button>
      </div>
      {!tasks.length ? <div className="space-y-2 px-4 pb-5 pt-2">
        <p className={muted}>You have no tasks of your own yet.</p>
        <Link href="/dashboard" className="text-sm text-sky-700 underline dark:text-sky-300">Open Sessions</Link>
      </div> : <>
        <label className="mx-4 mt-2 flex items-center gap-2 rounded-md border border-slate-300 px-3 focus-within:ring-2 focus-within:ring-sky-500 dark:border-slate-600">
          <Search size={16} aria-hidden className="shrink-0 text-slate-500" />
          <input ref={search} type="search" className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
            aria-label="Filter tasks" placeholder="Filter by task or ID" value={filter}
            onChange={event => changeFilter(event.target.value)} />
        </label>
        <div className="flex flex-wrap justify-end gap-1 px-2 py-1">
          <button type="button" className={button} onClick={() => setCollapsed(new Set())}>Expand all</button>
          <button type="button" className={button} onClick={() => setCollapsed(new Set(tasks.map(task => task.id)))}>Collapse all</button>
        </div>
        <div className="max-h-[48vh] overflow-y-auto border-t border-slate-200 p-2 dark:border-slate-700 lg:max-h-[65vh]">
          {nodes.length ? <ul ref={tree} aria-label="Your tasks">{nodes.map(node =>
            <Branch key={node.task.id} node={node} controls={controls} />)}</ul>
            : <p role="status" className={muted + ' p-3'}>No tasks match this filter.{' '}
              <button type="button" className="underline" onClick={() => changeFilter('')}>Clear filter</button>
            </p>}
        </div>
      </>}
    </section>
    <aside ref={pane} tabIndex={-1} aria-labelledby="rule-agent-prompt"
      className={card + ' scroll-mt-20 p-4 focus-visible:ring-2 focus-visible:ring-sky-500 sm:p-5' + (selected ? '' : ' hidden lg:block')}>
      <div className="flex items-start justify-between gap-2">
        <h2 id="rule-agent-prompt" className="font-semibold">Agent prompt</h2>
        {selected && <button type="button" onClick={back} className={button + ' -mt-2'} aria-label="Close prompt">
          <X size={17} aria-hidden /><span className="lg:hidden">Back to tasks</span>
        </button>}
      </div>
      {selected ? <>
        <div className="mb-4 mt-1 [overflow-wrap:anywhere]" aria-live="polite">
          <p className="text-lg font-medium">{selected.title || selected.id}</p>
          <code className="text-xs text-slate-500 dark:text-slate-400">{selected.id}</code>
        </div>
        <Prompt key={selection?.attempt} id={selected.id} reload={refresh} />
      </> : <div className="flex flex-col items-center px-4 py-10 text-center">
        <FileText size={32} aria-hidden className="mb-3 text-slate-400" />
        <p className="font-medium">Select a task to read its prompt</p>
        <p className={muted + ' mt-1 max-w-sm'}>Open a branch to see its own prompt and the tasks below it.</p>
      </div>}
    </aside>
  </div>;
}
