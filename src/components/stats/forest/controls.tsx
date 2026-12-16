import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GitFork, ListTree, Search, X } from 'lucide-react';
import { control, count, field, quiet } from '../display';
import { Badge, signals } from './health';
import type { Model } from './model';

export function Finder({model, jump}: {model: Model; jump: (id: string) => void}) {
  const [term, setTerm] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const q = term.trim().toLowerCase();
  const matches = q ? model.nodes.filter(n => n.task.title.toLowerCase().includes(q) || n.task.id.toLowerCase().includes(q)) : [];
  function go(taskId: string) {
    setTerm('');
    jump(taskId);
  }
  return <div className="relative min-w-0 flex-1 basis-full sm:basis-48"
    onKeyDown={event => {
      if (event.key==='Escape' && term) {event.stopPropagation(); setTerm(''); input.current?.focus();}
    }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTerm(''); }}>
    <Search size={15} className={'absolute left-3 top-3 '+quiet} aria-hidden />
    <input ref={input} type="search" placeholder="Find a task" aria-label="Find a task"
      autoComplete="off" value={term} onChange={e => setTerm(e.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && matches[0]) go(matches[0].task.id);
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-task-result]')?.focus();
        }
      }} className={field+' w-full pl-9'} />
    {q && <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2 pl-2">
        <p className={quiet+' text-xs'} role="status">
          {!matches.length ? 'No matching tasks' : matches.length>12 ? 'First 12 of '+count(matches.length) : count(matches.length)+' found'}
        </p>
        <button type="button" aria-label="Close task search" className="rounded p-2" onClick={() => {setTerm(''); input.current?.focus();}}>
          <X size={15} aria-hidden />
        </button>
      </div>
      {matches.slice(0,12).map(({task}) => <button type="button" key={task.id} onClick={() => go(task.id)} data-task-result
        onKeyDown={event => {
          if (event.key!=='ArrowDown' && event.key!=='ArrowUp') return;
          event.preventDefault();
          const item = event.currentTarget;
          const next = event.key==='ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
          if (next instanceof HTMLButtonElement) next.focus();
          else input.current?.focus();
        }}
        aria-label={'Go to '+task.title} className="block w-full rounded-md p-2 text-left text-sm hover:bg-sky-50 dark:hover:bg-slate-800">
        <span className="block truncate font-medium">{task.title}</span>
        <span className={'block truncate text-xs '+quiet}>{task.completed ? 'Completed' : 'Unfinished'} · {task.id}</span>
      </button>)}
    </div>}
  </div>;
}

export function ViewMode({list, setList}: {list:boolean; setList:(value:boolean) => void}) {
  return <div role="group" aria-label="Forest view" className="flex max-w-full flex-wrap gap-1">
    {([['Graph', GitFork, false],['Task list',ListTree,true]] as const).map(([name,Icon,value]) =>
      <button key={name} type="button" aria-label={name} title={name} aria-pressed={value===list} className={control +
        ' aria-pressed:border-sky-500 aria-pressed:bg-sky-50 aria-pressed:text-sky-800 dark:aria-pressed:bg-sky-950 dark:aria-pressed:text-sky-200'}
        onClick={() => setList(value)}><Icon size={15} aria-hidden /><span className="hidden sm:inline">{name}</span></button>)}
  </div>;
}

export function Key({model, context, toggle}: {model: Model; context: boolean; toggle: (show:boolean) => void}) {
  const shown = new Set(model.nodes.filter(n=>!n.task.completed).map(n=>n.task.health ?? 'unmeasured'));
  return <div className={quiet+' flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-3 text-xs'}>
    <span className="inline-flex items-center gap-1.5"><ArrowUp size={15} className="text-sky-600" aria-hidden />
      Unfinished · {count(model.counts.total-model.counts.completed)}</span>
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 rounded-sm bg-sky-800" aria-hidden />Roots · {count(model.roots.length)}</span>
    <span className="inline-flex items-center gap-1.5"><ArrowDown size={15} aria-hidden />Completed · {count(model.counts.completed)}</span>
    <span className="inline-flex items-center gap-1.5"><span className="w-6 border-t-2 border-slate-400" aria-hidden />Parent</span>
    <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5">
      <input type="checkbox" aria-label="Shared context" checked={context} onChange={e => toggle(e.target.checked)} className="size-4 rounded" />
      <span className="w-6 border-t-2 border-dashed border-slate-500 opacity-70" aria-hidden />Shared context
    </label>
    {model.references.some(edge => edge.type==='linked_session') &&
      <span className="inline-flex items-center gap-1.5"><span className="w-6 border-t-2 border-dotted border-slate-500" aria-hidden />Linked sessions</span>}
    {model.nodes.length>0 && <details className="basis-full">
      <summary className="w-fit cursor-pointer py-1.5 font-medium text-sky-800 dark:text-sky-300">Session signals and branch lengths</summary>
      <div className="flex flex-wrap gap-x-3 gap-y-2 py-1">
        {Array.from(shown,health => <span key={health} className="inline-flex items-center gap-1">
          <Badge health={health} />{signals[health].label}
        </span>)}
      </div>
      <p className="max-w-prose py-1 leading-5">
        Gray checks mark completed tasks. Other colors show current work or the latest session signal. A stale session stopped reporting.
        A completed turn can still need review. Within a level, more recorded rounds extend the branch up to 100 rounds.
        Ties and unmeasured tasks are staggered to save space.
      </p>
    </details>}
  </div>;
}
