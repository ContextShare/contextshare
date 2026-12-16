import { useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Circle, GitFork } from 'lucide-react';
import { active, control, quiet } from '../display';
import { describeTask, Measurements } from './health';
import type { Model } from './model';

const size = 25;

export function TaskList({model,selected,inspect}: {model: Model; selected?: string; inspect: (id:string) => void}) {
  const [page,setPage] = useState(() => Math.floor(Math.max(0,model.nodes.findIndex(n => n.task.id === selected))/size));
  const pages = Math.max(1,Math.ceil(model.nodes.length/size));
  const current = Math.min(page,pages-1);
  const start = current*size;
  return <div className="min-w-0 px-3 pb-3">
    <ol start={start+1} aria-label="Task hierarchy" className="max-h-[54svh] divide-y divide-slate-100 overflow-auto dark:divide-slate-800" key={current}>
      {model.nodes.slice(start,start+size).map(({task,depth}) => {
        const Icon = task.completed ? CheckCircle2 : depth ? Circle : GitFork;
        const parent = task.parent_id && model.byId.get(task.parent_id)?.task.title;
        const chosen = task.id === selected;
        const status = task.completed ? 'Completed' : 'Unfinished';
        return <li key={task.id} style={{paddingLeft:Math.min(depth,5)*12}}>
          <button type="button" data-task-id={task.id} aria-pressed={chosen}
            aria-label={'Inspect '+task.title} aria-description={describeTask(task,depth)} onClick={() => inspect(task.id)}
            className={'flex min-h-12 w-full items-center gap-2 rounded px-2 py-2 text-left text-sm ' +
              (chosen ? active : 'hover:bg-slate-50 dark:hover:bg-slate-800') + (task.completed ? ' '+quiet : '')}>
            <Icon size={15} aria-hidden className={'shrink-0 '+(task.completed ? quiet : 'text-sky-600')} />
            <span className="min-w-0">
              <span className={'block truncate ' + (!depth ? 'font-semibold' : 'font-medium')}>{task.title}</span>
              <span className={'block truncate text-xs ' + quiet}>
                {status} · {parent ? 'Level '+depth+' · '+parent : 'Root task'}
              </span>
              <span className={'mt-1 block text-xs '+quiet}><Measurements task={task} /></span>
            </span>
          </button>
        </li>;
      })}
    </ol>
    {pages>1 && <div className="mt-3 flex items-center justify-between text-xs">
      <button type="button" aria-label="Previous tasks" disabled={!current} onClick={() => setPage(current-1)} className={control}>
        <ChevronLeft size={16} aria-hidden />
      </button>
      <span>{current+1} of {pages}</span>
      <button type="button" aria-label="Next tasks" disabled={current===pages-1} onClick={() => setPage(current+1)} className={control}>
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>}
  </div>;
}
