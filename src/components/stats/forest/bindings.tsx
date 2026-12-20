import { useState } from 'react';
import type { ForestTask } from '@/lib/stats-forest';
import { control, count, quiet } from '../display';
import type { Model } from './model';

export function bindingLabel(task: ForestTask, nested: boolean) {
  const b = task.binding;
  if (!b) return task.session_count ? null : 'No personal sessions';
  if (b.direct) return 'Bound outside personal Stats';
  if (b.key_elsewhere) return 'Matching session elsewhere';
  return nested ? 'Sessions in descendants only' : 'No session found';
}

type Actions = {model: Model; jump:(id:string)=>void; review:(id:string)=>void};
const total = 'Without direct sessions';
const advice: Record<string,string> = {
  [total]:'Check the recording location first. Parent tasks can stay empty.',
  'Sessions in descendants only':'Keep the parent for planning. Open a recorded descendant to see the work without moving it.',
  'Bound outside personal Stats':'Review the recordings. Claim only your own imports, restore archived work or leave shared sessions as they are.',
  'Matching session elsewhere':'Compare both tasks. Keep an intentional move or move the recording back if it was misplaced.',
  'No session found':'Find an existing recording by title or ID. A planning task can stay empty.',
  'No personal sessions':'Check the task’s Sessions section for recordings you can access or link.',
};

function Action({task,model,jump,review}: Actions & {task:ForestTask}) {
  const child = model.recordedBelow.get(task.id);
  const b = task.binding;
  const style = control+' px-2 text-xs text-sky-800 dark:text-sky-200';
  if (!b) return <a className={style} href={'/tasks/'+encodeURIComponent(task.id)+'#sessions'}>Open task sessions</a>;
  if (!b.direct && !b.key_elsewhere && child) {
    return <button type="button" className={style} onClick={()=>jump(child)}>View recorded work</button>;
  }
  return <button type="button" className={style} onClick={()=>review(task.id)}>
    {b.direct ? 'Review recordings' : b.key_elsewhere ? 'Compare tasks' : 'Find a session'}
  </button>;
}

export function BindingNote({task,...actions}: Actions & {task: ForestTask}) {
  const nested = actions.model.recordedBelow.has(task.id);
  const label = bindingLabel(task,nested);
  if (!label) return null;
  const b = task.binding;
  const detail = !b ? 'Only your non-archived, non-group recordings count here. Other bindings may exist.'
    : b.direct ? [
      count(b.direct)+' directly bound',
      b.unowned && count(b.unowned)+' unowned',
      b.archived && count(b.archived)+' archived',
      b.group && count(b.group)+' group',
    ].filter(Boolean).join(' · ') + '. Only your non-archived, non-group sessions count here.'
    : null;
  return <div className={'rounded-lg border-l-4 px-3 py-2 text-xs leading-5 ' +
    (b?.direct===0 ? 'border-amber-500 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100'
      : 'border-slate-400 bg-slate-100 dark:bg-slate-800')}>
    <strong>{label}</strong>{detail && <p>{detail}</p>}
    <p className="mb-2">{advice[label]}</p>
    <Action task={task} {...actions} />
  </div>;
}

export function BindingReview({model,jump,review}: Actions) {
  const [selected,setSelected] = useState('');
  const groups = new Map<string,ForestTask[]>();
  const empty:ForestTask[] = [];
  for (const {task} of model.nodes) {
    const label = bindingLabel(task,model.recordedBelow.has(task.id));
    if (!label) continue;
    if (task.binding?.direct===0) empty.push(task);
    if (!groups.has(label)) groups.set(label,[]);
    groups.get(label)!.push(task);
  }
  if (!groups.size) return null;
  const options = empty.length ? new Map([[total,empty] as const,...groups]) : groups;
  const matches = options.get(selected);
  return <section aria-label="Session bindings" className="mx-4 mb-2 text-xs">
    <div className="flex flex-wrap items-center gap-1.5">
      {Array.from(options,([label,tasks]) => <button key={label} type="button" aria-expanded={label===selected}
        onClick={()=>setSelected(label===selected ? '' : label)}
        className={'min-h-8 rounded-lg border px-2 aria-expanded:ring-2 aria-expanded:ring-sky-500 ' +
          (label===total ? 'border-slate-400 font-semibold' : tasks[0].binding?.direct===0 ? 'border-amber-500 text-amber-900 dark:text-amber-200' : 'border-slate-400')}>
        {label===total ? count(tasks.length)+' without direct sessions' : label+' · '+count(tasks.length)}
      </button>)}
    </div>
    {matches && <p className={'mt-3 leading-5 '+quiet}>{advice[selected]}</p>}
    {matches && <ul className="mt-2 max-h-64 divide-y divide-slate-200 overflow-auto rounded-lg border dark:divide-slate-700 dark:border-slate-700">
      {matches.map(t => <li key={t.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
        <button type="button" onClick={()=>jump(t.id)}
          className="min-h-11 min-w-0 flex-1 basis-52 text-left hover:underline">
          <span className="block break-words font-medium">{t.title}</span>
          <span className={quiet+' break-all'}>{selected===total ? bindingLabel(t,model.recordedBelow.has(t.id)) : t.completed ? 'Completed' : 'Unfinished'} · {t.id}</span>
        </button>
        <Action task={t} model={model} jump={jump} review={review} />
      </li>)}
    </ul>}
  </section>;
}
