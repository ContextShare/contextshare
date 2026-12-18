import { CheckCircle2, GitFork, Minimize2 } from 'lucide-react';
import { count } from '../display';
import { bindingLabel } from './bindings';
import { Badge, describeTask, markerSignal, Measurements } from './health';
import { card, markerSize, type Camera, type Model, type Node, type Size } from './model';

type MarkerProps = {
  node: Node;
  nested: boolean;
  active: boolean;
  linked: boolean;
  zoom: number;
  tab: boolean;
  previewId?: string;
  inspect: (id: string) => void;
};

export function Marker({node,nested,active,linked,zoom,tab,previewId,inspect}: MarkerProps) {
  const {id,title,completed} = node.task;
  const root = node.depth === 0;
  const size = markerSize(node,active ? id : undefined);
  const point = size !== card;
  const compact = zoom < .59;
  const {Icon,color} = markerSignal(node.task);
  const tone = point
    ? 'border-white text-white dark:border-slate-800'
    : completed ? 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400'
      : root ? 'border-sky-800 bg-sky-800 text-white dark:border-sky-600 dark:bg-sky-700'
      : 'border-sky-300 bg-white text-slate-950 dark:border-sky-700 dark:bg-slate-900 dark:text-slate-100';
  // Give the point a wider tap area up to the space available in its row.
  const target = Math.min(48,Math.max(size.width,44/zoom));
  return <button type="button" aria-label={(active ? 'Collapse ' : 'Inspect ') + title}
    aria-description={[describeTask(node.task,node.depth),bindingLabel(node.task,nested)].filter(Boolean).join(' · ')}
    data-health={node.task.health ?? 'unmeasured'} data-rounds={node.task.round_count ?? 'unmeasured'}
    data-task-id={id} data-completed={completed} data-marker={root ? 'root' : point ? 'point' : 'expanded'}
    aria-pressed={active} aria-expanded={active} aria-describedby={previewId} tabIndex={tab ? 0 : -1}
    style={{...size,left:node.x-size.width/2,top:node.y-size.height/2,backgroundColor:point ? color : undefined}}
    onClick={() => inspect(id)}
    className={'absolute flex touch-none cursor-pointer flex-col items-center justify-center text-left shadow-sm ' +
      'hover:ring-2 hover:ring-sky-400 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-sky-600 ' +
      (point ? 'rounded-full border-2 ' : 'overflow-hidden rounded-xl border px-3 ') +
      (active ? 'ring-[3px] ring-sky-500 ring-offset-2 dark:ring-offset-slate-950 ' : linked ? 'ring-2 ring-slate-400 ' : '') + tone}>
    {point ? <>
      <span aria-hidden className="absolute rounded-full" style={{width:target,height:target}} />
      <Icon size={14} strokeWidth={3} aria-hidden />
    </> : <>
      <span className={'pointer-events-none flex w-full items-center gap-1.5 font-medium ' + (compact ? 'text-base' : 'text-[11px]') +
        (completed || root ? '' : ' text-sky-700 dark:text-sky-300')}>
        {completed ? <CheckCircle2 size={15} aria-hidden /> : root ? <GitFork size={15} aria-hidden /> : null}
        {root ? (completed ? 'Root · Completed' : 'Root task') : completed ? 'Completed' : 'Unfinished'}
        <span className="ml-auto flex items-center gap-1.5">
          {!completed && <Badge health={node.task.health} />}
          {active && <Minimize2 size={14} aria-hidden />}
        </span>
      </span>
      <span className={'pointer-events-none mt-1 w-full font-semibold [overflow-wrap:anywhere] ' +
        (compact ? 'truncate text-lg' : 'line-clamp-2 text-sm leading-[17px]')}>{title}</span>
    </>}
    {node.task.binding?.direct===0 && <span aria-hidden className={'absolute bg-amber-500 ' +
      (point ? '-right-1 -top-1 size-2.5 rounded-full ring-1 ring-white' : 'inset-y-0 left-0 w-1.5')} />}
  </button>;
}

type PreviewProps = {
  id: string;
  node: Node;
  model: Model;
  camera: Camera;
  size: Size;
};

// Keep the preview at reading size even when the canvas is zoomed out.
export function Preview({id,node,model,camera,size}: PreviewProps) {
  const {task,depth} = node;
  const x = size.width/2 + (node.x-camera.x)*camera.zoom;
  const y = size.height/2 + (node.y-camera.y)*camera.zoom;
  const width = Math.min(size.width-16,266);
  const left = Math.max(8,Math.min(x-width/2,size.width-width-8));
  const gap = Math.min(markerSize(node).height*camera.zoom/2+10,size.height/2-154);
  const vertical = y>size.height/2 ? {bottom:size.height-y+gap} : {top:y+gap};
  const children = model.children.get(task.id)?.length ?? 0;
  return <div id={id} role="tooltip" data-preview-id={task.id} style={{left,width,...vertical}}
    className="pointer-events-none absolute z-10 space-y-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs leading-4 text-slate-700 shadow-lg dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
    <p className="line-clamp-2 text-sm font-semibold leading-5 text-slate-950 [overflow-wrap:anywhere] dark:text-white">{task.title}</p>
    <p>{task.completed ? 'Completed' : 'Unfinished'} · {depth ? 'Level '+depth : 'Root task'}</p>
    <Measurements task={task} />
    <p>{count(task.session_count)} {task.session_count===1 ? 'session' : 'sessions'} in personal Stats · {count(children)} {children===1 ? 'child' : 'children'}</p>
    {!task.session_count && <p className="font-medium">{bindingLabel(task,model.recordedBelow.has(task.id))}</p>}
  </div>;
}
