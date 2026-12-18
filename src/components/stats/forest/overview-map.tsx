import { useEffect, useRef } from 'react';
import { card, point, type Camera, type Model, type Node, type Size } from './model';
import { markerSignal } from './health';
import { wireIndices } from './scene';

type Props = {
  model: Model;
  nodes: Node[];
  camera: Camera;
  size: Size;
  context: boolean;
  selected?: string;
};

// At the scale where hundreds of tasks fit in one viewport, thousands of
// tiny HTML buttons and SVG paths would make the graph hard to move. Draw
// the overview in screen space. Zooming in restores the detailed controls.
export function OverviewMap({model, nodes, camera, size, context, selected}: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const frame = requestAnimationFrame(() => {
      const g = canvas.getContext('2d');
      if (!g) return;
      canvas.width = Math.ceil(size.width*ratio);
      canvas.height = Math.ceil(size.height*ratio);
      g.setTransform(ratio,0,0,ratio,0,0);
      const k = camera.zoom;
      const width = Math.max(2,card.width*k), height = Math.max(2,card.height*k);
      const x = (n:Node) => (n.x-camera.x)*k+size.width/2;
      const y = (n:Node) => (n.y-camera.y)*k+size.height/2;
      const parents = new Path2D(), links = new Path2D(), highlighted = new Path2D();
      // Merge wires that become indistinguishable in this viewport.
      const cells = new Set<string>();
      for (const index of wireIndices(model,nodes)) {
        const {from,to,reference} = model.wires[index];
        if (!context && reference) continue;
        const a = model.byId.get(from)!, b = model.byId.get(to)!;
        const x1=x(a), y1=y(a), x2=x(b), y2=y(b);
        const chosen = from===selected || to===selected;
        if (Math.abs(x1-x2)+Math.abs(y1-y2)<1 && !chosen) continue;
        const key = [reference ? 1 : 0, Math.round(x1),Math.round(y1),Math.round(x2),Math.round(y2)].join(',');
        if (!chosen && cells.has(key)) continue;
        cells.add(key);
        const path = reference ? links : chosen ? highlighted : parents;
        path.moveTo(x1,y1);
        const spread = reference ? width*.85+4 : 0;
        if (y1===y2) path.bezierCurveTo(x1,y1-height-5,x2,y2-height-5,x2,y2);
        else path.bezierCurveTo(x1+spread,(y1+y2)/2,x2+spread,(y1+y2)/2,x2,y2);
      }
      g.lineWidth = 1;
      g.strokeStyle = '#94a3b8';
      g.stroke(parents);
      g.strokeStyle = '#0284c7';
      g.stroke(highlighted);
      if (context) {
        g.setLineDash([2,2]);
        g.strokeStyle = 'rgba(100,116,139,.58)';
        g.stroke(links);
        g.setLineDash([]);
      }
      const radius = Math.max(1.5,point.width*k/2);
      for (const n of nodes) {
        g.fillStyle = n.task.binding?.direct===0 ? '#d97706'
          : !n.depth && !n.task.completed ? '#075985' : markerSignal(n.task).color;
        if (!n.depth || n.task.id===selected) g.fillRect(x(n)-width/2,y(n)-height/2,width,height);
        else {
          g.beginPath();
          g.arc(x(n),y(n),radius,0,2*Math.PI);
          g.fill();
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  },[model,nodes,camera,size,context,selected]);

  return <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}
