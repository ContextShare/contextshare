import { useState } from 'react';
import type { ForestTask } from '@/lib/stats-forest';
import { count, quiet } from '../display';
import type { Model } from './model';

export function bindingLabel(task: ForestTask, nested: boolean) {
  const b = task.binding;
  if (!b) return task.session_count ? null : 'No personal sessions';
  if (b.direct) return 'Bound outside personal Stats';
  if (b.key_elsewhere) return 'Matching session elsewhere';
  return nested ? 'Sessions in descendants only' : 'No session found';
}

export function BindingNote({task, nested}: {task: ForestTask; nested: boolean}) {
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
    : b.key_elsewhere ? 'No direct session. A session with the same source key belongs to another task. Check the task history before relinking.'
    : nested ? 'No direct session. A descendant has a recording, possibly outside this project filter.'
    : 'No direct session or recording on a visible descendant. This alone cannot establish a sync failure.';
  return <div className={'rounded-lg border-l-4 px-3 py-2 text-xs leading-5 ' +
    (b?.direct===0 ? 'border-amber-500 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100'
      : 'border-slate-400 bg-slate-100 dark:bg-slate-800')}>
    <strong>{label}</strong><p>{detail}</p>
  </div>;
}

export function BindingReview({model,jump}: {model: Model; jump: (id: string) => void}) {
  const [selected,setSelected] = useState('');
  const groups = new Map<string,ForestTask[]>();
  let empty = 0;
  for (const {task} of model.nodes) {
    const label = bindingLabel(task,model.recordedBelow.has(task.id));
    if (!label) continue;
    if (task.binding?.direct===0) empty++;
    if (!groups.has(label)) groups.set(label,[]);
    groups.get(label)!.push(task);
  }
  if (!groups.size) return null;
  const matches = groups.get(selected);
  return <section aria-label="Session bindings" className="mx-4 mb-2 text-xs">
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 font-medium">{empty ? count(empty)+' without direct sessions' : 'Session review'}</span>
      {Array.from(groups,([label,tasks]) => <button key={label} type="button" aria-expanded={label===selected}
        onClick={()=>setSelected(label===selected ? '' : label)}
        className={'min-h-8 rounded-lg border px-2 aria-expanded:ring-2 aria-expanded:ring-sky-500 ' +
          (tasks[0].binding?.direct===0 ? 'border-amber-500 text-amber-900 dark:text-amber-200' : 'border-slate-400')}>
        {label} · {count(tasks.length)}
      </button>)}
    </div>
    {matches && <ul className="mt-2 max-h-52 divide-y divide-slate-200 overflow-auto rounded-lg border dark:divide-slate-700 dark:border-slate-700">
      {matches.map(t => <li key={t.id}>
        <button type="button" onClick={()=>jump(t.id)}
          className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-2 px-3 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800">
          <span className="min-w-0 break-words font-medium">{t.title}</span>
          <span className={quiet+' break-all'}>{t.completed ? 'Completed' : 'Unfinished'} · {t.id}</span>
        </button>
      </li>)}
    </ul>}
  </section>;
}
