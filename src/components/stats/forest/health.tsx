import { Check, CircleCheck, Clock3, Minus, Pause, Play, X } from 'lucide-react';
import type { ForestHealth, ForestTask } from '@/lib/stats-forest';
import { count } from '../display';

export const signals = {
  working: {label:'Working', color:'#047857', Icon:Play},
  turn_complete: {label:'Turn complete', color:'#0369a1', Icon:CircleCheck},
  interrupted: {label:'Interrupted', color:'#a16207', Icon:Pause},
  failed: {label:'Failed', color:'#be123c', Icon:X},
  stale: {label:'Stale', color:'#7e22ce', Icon:Clock3},
  unmeasured: {label:'Unmeasured', color:'#475569', Icon:Minus},
} as const;

export const archived = {label:'Completed', color:'#64748b', Icon:Check};
export const signal = (task: ForestTask) => signals[task.health] ?? signals.unmeasured;
export const markerSignal = (task: ForestTask) => task.completed ? archived : signal(task);
export const rounds = (task: ForestTask) => task.round_count == null ? 'Rounds unmeasured' :
  count(task.round_count) + (task.round_count === 1 ? ' round' : ' rounds');

export const describeTask = (task: ForestTask, depth: number) =>
  [task.completed ? 'Completed' : 'Unfinished',depth ? 'Level '+depth : 'Root task',
    'Session signal '+signal(task).label,rounds(task)].join(' · ');

export function Badge({health}: {health: ForestHealth}) {
  const {Icon,color} = signals[health] ?? signals.unmeasured;
  return <span aria-hidden className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-white ring-1 ring-white/60"
    style={{backgroundColor:color}}><Icon size={11} strokeWidth={3} /></span>;
}

export function Measurements({task}: {task: ForestTask}) {
  return <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
    <span className="inline-flex items-center gap-1.5">
      <Badge health={task.health} /><span className="sr-only">Session signal </span>{signal(task).label}
    </span>
    <span aria-hidden>·</span><span>{rounds(task)}</span>
  </span>;
}
