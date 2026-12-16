import { useMemo, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { control, quiet } from '../display';
import type { Camera, Model, Node, Size } from './model';

function nearestRoot(roots: Node[], x: number) {
  let a = 0, b = roots.length-1;
  while (a < b) {
    const mid = (a+b)>>1;
    if (x <= (roots[mid].x+roots[mid+1].x)/2) b=mid;
    else a=mid+1;
  }
  return a;
}

function miniature(model: Model) {
  const left = model.center-model.width/2;
  const top = model.middle-model.height/2;
  const x = (v:number) => (v-left)*1000/model.width;
  const y = (v:number) => (v-top)*42/model.height;
  const marks = [new Set<string>(), new Set<string>(), new Set<string>()];
  for (const n of model.nodes) {
    // Bound the thumbnail to whole display cells, even with thousands
    // of tasks in the same row. The main graph retains every task.
    marks[n.task.completed ? 2 : n.depth ? 1 : 0].add('M'+Math.round(x(n.x))+' '+Math.round(y(n.y))+'h.1');
  }
  return {x,y,paths:marks.map(group=>[...group].join(' ')),roots:model.roots.map(id=>model.byId.get(id)!)};
}

type Props = {model: Model; camera: Camera; size: Size; change: (camera:Camera)=>void};

export function Navigator({model,camera,size,change}: Props) {
  const {x,y,paths,roots} = useMemo(()=>miniature(model),[model]);
  if (roots.length<2 || model.width*.93<=size.width) return null;
  const active = nearestRoot(roots,camera.x);
  const title = roots[active].task.title;
  const w = Math.min(1000,Math.max(6,1000*size.width/(model.width*camera.zoom)));
  const h = Math.min(42,Math.max(5,42*size.height/(model.height*camera.zoom)));
  function go(index:number) {
    const node = roots[index];
    if (node) change({x:node.x,y:0,zoom:Math.max(.93,camera.zoom)});
  }
  function move(event:PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX-bounds.left)/bounds.width;
    go(nearestRoot(roots,model.center+(position-.5)*model.width));
  }
  return <div className="space-y-1 border-t border-slate-200 px-3 py-2 dark:border-slate-700">
    <div className="flex items-center gap-1.5">
      <button type="button" aria-label="Previous root task" disabled={!active} onClick={()=>go(active-1)}
        className={control+' px-2.5'}><ChevronLeft size={15} aria-hidden /></button>
      <div role="slider" tabIndex={0} aria-label="Browse root tasks" aria-valuemin={1} aria-valuemax={roots.length}
        aria-valuenow={active+1} aria-valuetext={title+' · '+(active+1)+' of '+roots.length}
        title="Choose a root task or drag to move between trees"
        className="min-w-0 flex-1 cursor-ew-resize touch-none rounded bg-slate-50 px-1 outline-offset-2 focus-visible:outline-sky-600 dark:bg-slate-950"
        onPointerDown={e=>{if(e.button===0){e.currentTarget.setPointerCapture(e.pointerId); move(e);}}}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)) move(e);}}
        onKeyDown={e=>{
          if (e.key==='Home') go(0);
          else if (e.key==='End') go(roots.length-1);
          else if (e.key==='ArrowLeft'||e.key==='ArrowDown') go(active-1);
          else if (e.key==='ArrowRight'||e.key==='ArrowUp') go(active+1);
          else return;
          e.preventDefault();
        }}>
        <svg className="pointer-events-none h-11 w-full" viewBox="0 0 1000 42" preserveAspectRatio="none" aria-hidden>
          <path d={'M0 '+y(0)+'H1000'} className="stroke-sky-200 dark:stroke-sky-950"/>
          {paths.map((d,i)=><path key={i} d={d} fill="none" stroke={['#0369a1','#38bdf8','#94a3b8'][i]}
            strokeWidth={i===0 ? 6 : 4} vectorEffect="non-scaling-stroke" strokeLinecap="round" />)}
          <rect x={Math.min(1000-w,Math.max(0,x(camera.x)-w/2))} width={w}
            y={Math.min(42-h,Math.max(0,y(camera.y)-h/2))} height={h}
            className="fill-sky-500/10 stroke-sky-600 dark:stroke-sky-400" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <button type="button" aria-label="Next root task" disabled={active===roots.length-1} onClick={()=>go(active+1)}
        className={control+' px-2.5'}><ChevronRight size={15} aria-hidden /></button>
    </div>
    <div className={quiet+' flex items-center justify-center gap-1.5 text-xs'}>
      {w===1000 ? <span>{roots.length} trees · Select a root to zoom in</span> : <>
        <span className="shrink-0 tabular-nums">Tree {active+1} of {roots.length}</span>
        <span aria-hidden>·</span><span className="truncate" title={title}>{title}</span>
      </>}
    </div>
  </div>;
}
