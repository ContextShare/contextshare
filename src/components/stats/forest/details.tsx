import Link from 'next/link';
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Circle, GitFork, Link2, X } from 'lucide-react';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { control, count, link, quiet } from '../display';
import { Measurements } from './health';
import { BindingNote } from './bindings';
import { ContextUsagePanel } from '../context-usage';
import { referenceName, type Model, type Node } from './model';

type Props = {model: Model; node: Node; close: () => void; jump: (id: string) => void; review:(id:string)=>void};

export function Details({model,node,close,jump,review}: Props) {
  const { task } = node;
  const linked = model.links.get(task.id) ?? [];
  const children = model.children.get(task.id) ?? [];
  const rules = useComponentEnabled('contextrules');
  const Icon = task.completed ? CheckCircle2 : Circle;
  function go(id: string, label: string) {
    const target = model.byId.get(id)?.task;
    if (!target) return null;
    return <button type="button" onClick={() => jump(id)}
      className="block min-h-11 w-full min-w-0 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800">
      <span className={'block text-xs ' + quiet}>{label}</span>
      <span className="mt-0.5 block break-words font-medium text-sky-800 dark:text-sky-300">{target.title}</span>
    </button>;
  }

  return <section aria-label="Task details" tabIndex={-1} data-forest-details
    className="min-w-0 scroll-mt-24 space-y-3 overflow-auto border-t border-slate-200 p-4 text-sm outline-none dark:border-slate-700 xl:max-h-[calc(52svh+4rem)] xl:border-l xl:border-t-0">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className={'flex flex-wrap items-center gap-1.5 text-xs ' + quiet}>
          <Icon size={14} aria-hidden />{task.completed ? 'Completed' : 'Unfinished'} · {node.depth ? 'Level '+node.depth : 'Root task'}
        </div>
        <h3 className="mt-1.5 break-words text-base font-semibold">{task.title}</h3>
      </div>
      <button type="button" onClick={close} aria-label="Close task details" className={control + ' px-2.5'}>
        <X size={16} aria-hidden />
      </button>
    </div>
    <div className={'space-y-1 text-xs ' + quiet}>
      <Measurements task={task} />
      {task.projects.length > 0 && <p className="break-words">{task.projects.map(project => project.name).join(' · ')}</p>}
      <p>{count(task.session_count)} {task.session_count===1 ? 'session' : 'sessions'} in personal Stats · Updated {new Date(task.updated_at).toLocaleDateString()}</p>
      <code className="block break-all">{task.id}</code>
    </div>
    <BindingNote task={task} model={model} jump={jump} review={review} />
    {task.legacy
      ? <p className={quiet}>Imported task without an owner. Personal context usage is unavailable.</p>
      : <ContextUsagePanel taskId={task.id} />}
    {rules && !task.legacy && <Link href={'/rules?task_id='+encodeURIComponent(task.id)} prefetch={false} className={link}>
      View task prompt <ArrowUpRight size={15} aria-hidden />
    </Link>}
    <div className="border-t border-slate-200 pt-3 dark:border-slate-700">
      <h4 className="flex items-center gap-2 font-medium"><Link2 size={15} aria-hidden />Context and links · {linked.length}</h4>
      {linked.some(edge => edge.type==='inherited_brief') &&
        <p className={'mt-1 text-xs leading-5 '+quiet}>The current policy allows these task instructions to be shared. This does not confirm they were read.</p>}
      {linked.some(edge => edge.type==='task_bridge') &&
        <p className={'mt-1 text-xs leading-5 '+quiet}>An arrow points from a source to the task with an L2 shortcut. The bridge alone does not confirm a read.</p>}
      {!linked.length ? <p className={'mt-2 text-xs ' + quiet}>No recorded links in this view.</p> :
        <ul className="mt-1 max-h-64 divide-y divide-slate-100 overflow-auto dark:divide-slate-800">
          {linked.map((edge,i) => {
            const inbound = edge.to === task.id;
            const neutral = edge.type === 'linked_session';
            const Direction = neutral ? Link2 : inbound ? ArrowDownLeft : ArrowUpRight;
            const name = edge.type==='inherited_brief' && edge.revision===null ? 'Inherited description' : referenceName[edge.type];
            const label = name + (edge.revision ? ' · rev '+edge.revision : '') +
              (neutral ? '' : inbound ? ' · from' : ' · to');
            return <li key={i} className="flex items-center gap-1">
              <Direction size={14} className={'shrink-0 ' + quiet} aria-hidden />
              {go(inbound ? edge.from : edge.to,label)}
            </li>;
          })}
        </ul>}
    </div>
    <div className="border-t border-slate-200 pt-3 dark:border-slate-700">
      <h4 className="flex items-center gap-2 font-medium"><GitFork size={15} aria-hidden />Task branch</h4>
      {!node.depth && !children.length && <p className={quiet + ' mt-2 text-xs'}>Standalone root task.</p>}
      {task.parent_id && go(task.parent_id,'Parent')}
      {children.length > 0 && <ul className="max-h-52 overflow-auto">
        {children.map(id => <li key={id}>{go(id,'Child · '+(model.byId.get(id)?.task.completed ? 'Completed' : 'Unfinished'))}</li>)}
      </ul>}
    </div>
  </section>;
}
