import { useId, useMemo, useRef, type KeyboardEvent } from 'react';
import { CheckCircle2, Circle, GitFork, Maximize2, Minus, Plus } from 'lucide-react';
import { control, quiet } from '../display';
import { card, type Model, type Node } from './model';
import { useCamera } from './use-camera';
import { hitTask, sceneFor, wireIndices } from './scene';
import { OverviewMap } from './overview-map';
import { Navigator } from './navigator';

type Props = {
  model: Model;
  target: {id: string} | null;
  selected?: string;
  context: boolean;
  inspect: (id: string) => void;
};

function NodeButton({node, active, linked, compact, tab, inspect}: {
  node: Node; active: boolean; linked: boolean; compact: boolean; tab: boolean; inspect: (id: string) => void;
}) {
  const {id,title,completed} = node.task;
  const root = node.depth === 0;
  const Icon = completed ? CheckCircle2 : root ? GitFork : Circle;
  const style = completed
    ? 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400'
    : root ? 'border-sky-800 bg-sky-800 text-white dark:border-sky-600 dark:bg-sky-700'
    : 'border-sky-300 bg-white text-slate-950 dark:border-sky-700 dark:bg-slate-900 dark:text-slate-100';
  return <button type="button" aria-label={'Inspect '+title} data-task-id={id} data-completed={completed}
    aria-pressed={active} title={title} tabIndex={tab ? 0 : -1}
    style={{width:card.width,height:card.height,left:node.x-card.width/2,top:node.y-card.height/2}}
    onClick={() => inspect(id)}
    className={'absolute flex cursor-pointer flex-col justify-center overflow-hidden rounded-xl border px-3 text-left shadow-sm ' +
      'hover:ring-2 hover:ring-sky-400 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-sky-600 ' +
      (active ? 'ring-[3px] ring-sky-500 ring-offset-2 dark:ring-offset-slate-950 ' : linked ? 'ring-2 ring-slate-400 ' : '') + style}>
    <span className={'flex w-full items-center gap-1.5 font-medium ' + (compact ? 'text-base' : 'text-[11px]') +
      (completed || root ? '' : ' text-sky-700 dark:text-sky-300')}>
      <Icon size={compact ? 20 : 12} aria-hidden />
      {root ? (completed ? 'Root · Completed' : 'Root task') : completed ? 'Completed' : 'Unfinished'}
    </span>
    <span className={'mt-1 w-full font-semibold [overflow-wrap:anywhere] ' +
      (compact ? 'truncate text-lg' : 'line-clamp-2 text-sm leading-[17px]')}>{title}</span>
  </button>;
}

export function Graph({model, target, selected, inspect, context}: Props) {
  const {screen,camera,size,gestures,moving,pan,change,zoom,reset,isTap} = useCamera(model,target,selected);
  const k = camera.zoom;
  const id = useId().replaceAll(':','');
  const linked = useMemo(() => {
    const linked = new Set<string>();
    if (!selected) return linked;
    for (const index of model.incident.get(selected) ?? []) {
      const wire = model.wires[index];
      if (wire.reference && !context) continue;
      linked.add(wire.from === selected ? wire.to : wire.from);
    }
    return linked;
  },[model,selected,context]);
  const focus = useRef<string>();
  const {near,visible,ids,overview} = sceneFor(model,camera,size);
  const tabbable = [selected,focus.current,model.first?.task.id].find(key => key && ids.has(key)) ?? visible[0]?.task.id;
  const buttons = overview ? visible.filter(n=>n.task.id===tabbable || n.task.id===selected) : near;
  const indices = overview ? [] : Array.from(wireIndices(model,near));

  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const directions: Record<string, [number,number]> = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    if (e.key==='+' || e.key==='=') zoom(1.25);
    else if (e.key==='-') zoom(.8);
    else if (e.key==='0') reset();
    else if (Object.hasOwn(directions,e.key)) {
      const [dx,dy] = directions[e.key];
      const current = model.byId.get((e.target as HTMLElement).dataset.taskId ?? '');
      if (!current || e.shiftKey) pan(-dx*100,-dy*100);
      else {
        let nearest: Node | undefined;
        let best = Infinity;
        for (const n of model.nodes) {
          const x = n.x-current.x, y = n.y-current.y;
          if (x*dx+y*dy <= 0) continue;
          const score = Math.hypot(x,y) + Math.abs(x*dy-y*dx)*.7;
          if (score < best) {best=score; nearest=n;}
        }
        if (nearest) {
          const key = nearest.task.id;
          focus.current = key;
          change({x:nearest.x,y:nearest.y,zoom:Math.max(k,.85)});
          requestAnimationFrame(() => Array.from(screen.current?.querySelectorAll<HTMLButtonElement>('[data-task-id]') ?? [])
            .find(button => button.dataset.taskId===key)?.focus({preventScroll:true}));
        }
      }
    } else return;
    e.preventDefault();
  }

  return <div className="min-w-0">
    <div role="group" aria-label="Task dependency graph" aria-describedby={id+'-tips'} ref={screen} tabIndex={0}
      onKeyDown={keydown} {...gestures}
      onClick={event => {
        if (!overview || !isTap() || (event.target as Element).closest('button')) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const node = hitTask(near,camera,size,{x:event.clientX-rect.left,y:event.clientY-rect.top});
        if (node) {change({x:node.x,y:node.y,zoom:1}); inspect(node.task.id);}
      }}
      className={`relative isolate h-[clamp(350px,52svh,560px)] touch-none select-none overflow-clip bg-slate-50 text-slate-200 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:bg-slate-950 dark:text-slate-800 ${moving ? 'cursor-grabbing' : 'cursor-grab'}`}
      style={{backgroundImage:'radial-gradient(currentColor 1px, transparent 1px)',backgroundSize:'18px 18px'}}>
      <div className="pointer-events-none absolute inset-x-0 h-px bg-sky-200 dark:bg-sky-900"
        style={{top: size.height/2-camera.y*k}} />
      {overview && <OverviewMap model={model} nodes={near} camera={camera} size={size} context={context} selected={selected} />}
      <div className="absolute origin-top-left" style={{transform:
        `translate(${size.width/2-camera.x*k}px,${size.height/2-camera.y*k}px) scale(${k})`}}>
        <svg width="1" height="1" aria-hidden className="pointer-events-none absolute overflow-visible" fill="none">
          <defs><marker id={id+'-arrow'} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0 0L7 3.5L0 7Z" fill="#64748b" />
          </marker></defs>
          {indices.map(i => {
            const {from,to,reference} = model.wires[i];
            if (reference && !context) return null;
            const active = selected===from || selected===to;
            const neutral = reference?.type==='linked_session';
            return <path key={i} data-edge={reference ? 'context' : 'parent'} data-from={from} data-to={to}
              data-reference={reference?.type} d={model.wires[i].path}
              stroke={reference ? '#64748b' : active ? '#0284c7' : '#94a3b8'} strokeWidth={active ? 2.5 : 1.7}
              strokeLinecap="round" strokeLinejoin="round" strokeDasharray={reference ? neutral ? '2 5' : '6 5' : undefined}
              opacity={reference ? active ? .82 : .54 : selected && !active ? .5 : 1}
              markerEnd={reference && !neutral ? 'url(#'+id+'-arrow)' : undefined} />;
          })}
        </svg>
        {buttons.map(node => <NodeButton key={node.task.id} node={node} active={node.task.id===selected}
          linked={linked.has(node.task.id)} compact={k<.59} tab={tabbable===node.task.id} inspect={inspect} />)}
      </div>
    </div>
    <Navigator model={model} camera={camera} size={size} change={change} />
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 dark:border-slate-700">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="Zoom out" className={control + ' px-2.5'} onClick={() => zoom(.8)}>
          <Minus size={15} aria-hidden />
        </button>
        <span className="w-12 text-center text-xs tabular-nums">{k < .01 ? '<1' : Math.round(100*k)}%</span>
        <button type="button" aria-label="Zoom in" className={control + ' px-2.5'} onClick={() => zoom(1.25)}>
          <Plus size={15} aria-hidden />
        </button>
        <button type="button" className={control} onClick={reset}><Maximize2 size={15} aria-hidden />Fit forest</button>
        {visible.length !== model.nodes.length && <span className={quiet+' px-1 text-xs tabular-nums'}>
          {visible.length} of {model.nodes.length} in view
        </span>}
      </div>
      <p id={id+'-tips'} className={quiet+' max-w-md text-xs leading-5'}>
        {overview ? 'Select a marker to zoom in or use Task list to browse by name. ' : 'Use arrow keys between tasks and Enter to inspect. '}
        Drag to pan. Pinch or use Ctrl + scroll to zoom.</p>
    </div>
  </div>;
}
