import type { ForestReference } from '@/lib/stats-forest';
import type { Node, Size } from './model';

type Band = { top: number; bottom: number; spans: {left: number; right: number}[] };
const level = (n: Node) => n.task.completed ? n.depth : -n.depth;

// Leave each marker a vertical way out of its own staggered band. Only bend
// in the gaps between generations. A column can be reused in every other band.
function lane(band: Band, x: number, side: number) {
  const spans = band.spans;
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo+hi) >> 1;
    if (spans[mid].right < x) lo = mid+1;
    else hi = mid;
  }
  const span = spans[lo];
  return !span || span.left > x ? x : side > 0 ? span.right : span.left;
}

export function pathsBetween(nodes: Node[], size: (n: Node) => Size, left: number, right: number) {
  const bands = new Map<number, Band>();
  for (const node of nodes) {
    const key = level(node);
    const band: Band = bands.get(key) ?? {top: Infinity, bottom: -Infinity, spans: []};
    const {width,height} = size(node);
    band.top = Math.min(band.top, node.y-height/2);
    band.bottom = Math.max(band.bottom, node.y+height/2);
    band.spans.push({left:node.x-width/2-2, right:node.x+width/2+2});
    bands.set(key,band);
  }
  // A signed depth may be empty after a task is reopened or archived.
  const order = [...bands.keys()].sort((a,b) => a-b);
  const index = new Map(order.map((key,i) => [key,i]));
  const rows = order.map(key => bands.get(key)!);
  for (const band of rows) band.spans.sort((a,b) => a.left-b.left);

  return function pathFor(start: Node, end: Node, kind?: ForestReference['type']) {
    const from = index.get(level(start))!, to = index.get(level(end))!;
    const linked = kind === 'linked_session', source = kind === 'source_session';
    const sign = Math.sign(to-from) || (linked ? -1 : 1);
    const side = Math.sign(end.x-start.x) || (source || kind === 'inherited_brief' ? -1 : 1);
    const port = (n: Node) => !kind ? n.x : n.x + side * (size(n).width > 24
      ? linked ? 72 : source ? 51 : 26
      : linked ? 7 : source ? 5 : 3);
    const enter = (i: number) => sign > 0 ? rows[i].top : rows[i].bottom;
    const exit = (i: number) => sign > 0 ? rows[i].bottom : rows[i].top;
    let x = port(start), y = exit(from);
    const target = port(end);
    let path = 'M'+x+' '+(start.y+sign*size(start).height/2)+' V'+y;
    if (from === to) {
      const bend = y+sign*28;
      return path+' C'+x+' '+bend+' '+target+' '+bend+' '+target+' '+y+' V'+(end.y+sign*size(end).height/2);
    }
    function cross(next: number, edge: number) {
      const mid = (y+edge)/2;
      path += ' C'+x+' '+mid+' '+next+' '+mid+' '+next+' '+edge;
      x = next;
    }
    if (Math.abs(to-from) > 1) {
      // Bound the path cost of a very deep imported continuation.
      if (Math.abs(to-from) > 64) {
        cross(side > 0 ? right+12 : left-12, enter(from+sign));
        y = exit(to-sign);
        path += ' V'+y;
      } else {
        const offset = !kind ? 0 : linked ? 10 : source ? -8 : 5;
        const anchor = (x+target)/2+offset;
        for (let i=from+sign; i!==to; i+=sign) {
          cross(lane(rows[i],anchor,side),enter(i));
          y = exit(i);
          path += ' V'+y;
        }
      }
    }
    cross(target,enter(to));
    return path+' V'+(end.y-sign*size(end).height/2);
  };
}
