import { useMemo, useRef, useState } from 'react';
import type { StatsForest } from '@/lib/stats-forest';
import { field, quiet } from '../display';
import { Finder, Key, ViewMode } from './controls';
import { Details } from './details';
import { Graph } from './graph';
import { TaskList } from './list';
import { makeModel, projectsOf } from './model';

export function ForestBrowser({data}: {data: StatsForest}) {
  const root = useRef<HTMLDivElement>(null);
  const [project,setProject] = useState('');
  const [selected,setSelected] = useState<string>();
  const [target,setTarget] = useState<{id:string} | null>(null);
  const [context,setContext] = useState(true);
  const [list,setList] = useState(false);
  const choices = useMemo(() => projectsOf(data.tasks),[data]);
  const filter = choices.some(([id]) => id === project) ? project : '';
  const model = useMemo(() => {
    try { return makeModel(data,filter,selected); }
    catch { return null; }
  },[data,filter,selected]);
  if (!model) return <p role="alert" className="p-4 text-sm">A task relationship is invalid. Refresh the forest or check the parent links in Projects.</p>;
  if (!model.nodes.length) return <p className={quiet+' px-4 pb-5 text-sm'}>No tasks to display. Tasks you own will appear here.</p>;

  const current = selected ? model.byId.get(selected) : undefined;
  function inspect(id: string) {
    setSelected(id);
    requestAnimationFrame(() => {
      const details = root.current?.querySelector<HTMLElement>('[data-forest-details]');
      details?.focus({preventScroll:true});
      if (window.matchMedia('(max-width: 1279px)').matches) details?.scrollIntoView({block:'nearest'});
    });
  }
  function jump(id: string) {
    setTarget({id});
    inspect(id);
  }
  function close() {
    setSelected(undefined);
    requestAnimationFrame(() => {
      const origin = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [])
        .find(button => button.dataset.taskId===selected);
      if (origin) {
        origin.focus({preventScroll:true});
        root.current?.querySelector<HTMLElement>('[aria-label="Task dependency graph"]')?.scrollIntoView({block:'nearest'});
      } else root.current?.querySelector('input')?.focus();
    });
  }

  return <div ref={root} onKeyDown={e => { if (e.key==='Escape' && current) close(); }}>
    <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
      <Finder key={filter} model={model} jump={jump} />
      <select className={field+' grow basis-28 sm:w-56 sm:grow-0 sm:basis-auto'} aria-label="Filter forest by project" value={filter}
        onChange={e => {setProject(e.target.value); setTarget(null); setSelected(undefined);}}>
        <option value="">All projects</option>
        {choices.map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <ViewMode list={list} setList={showList => {
        if (list === showList) return;
        setTarget(current ? {id:current.task.id} : null);
        setList(showList);
      }} />
    </div>
    {filter && <p className={quiet+' px-4 pb-2 text-xs'} role="status">
      Showing {model.nodes.length} of {data.tasks.length} tasks, including this project’s parent tasks.
    </p>}
    <Key model={model} context={context} toggle={setContext} />
    <div className={'grid min-w-0 items-start border-t border-slate-200 dark:border-slate-700 ' +
        (current ? 'xl:grid-cols-[minmax(0,1fr)_19rem]' : 'grid-cols-1')}>
      {list
        ? <TaskList key={filter+':'+(target?.id ?? '')} model={model} selected={current?.task.id} inspect={inspect} />
        : <Graph key={filter} model={model} selected={current?.task.id} target={target} context={context}
          inspect={id => id===selected ? close() : inspect(id)} />}
      {current && <Details node={current} model={model} close={close} jump={jump} />}
    </div>
  </div>;
}
