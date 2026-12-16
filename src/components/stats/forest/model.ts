import { layoutBranches } from '@/lib/stats/branches.mjs';
import type { ForestReference, ForestTask, StatsForest } from '@/lib/stats-forest';

export const card = {width: 196, height: 72};
export const point = {width: 24, height: 24};
export const pitch = {x: 148, y: 104};
export type Point = {x: number; y: number};
export type Size = {width: number; height: number};
export type Camera = Point & {zoom: number};
export type Node = Point & {task: ForestTask; depth: number};
export function markerSize(node: Node, selected?: string) {
  return !node.depth || node.task.id===selected ? card : point;
}
export type Wire = {from: string; to: string; path: string; reference?: ForestReference};
export const referenceName: Record<ForestReference['type'], string> = {
  inherited_brief: 'Inherited brief',
  source_session: 'Source session',
  linked_session: 'Linked sessions',
  cited_decision: 'Cited decision',
  dependency: 'Dependency',
};

export function projectsOf(tasks: ForestTask[]) {
  const names = new Map<string,string>();
  for (const task of tasks) for (const project of task.projects) names.set(project.id, project.name);
  return [...names].sort(([a,name],[b,other]) => name.localeCompare(other) || a.localeCompare(b));
}

// A project selection keeps the ancestors that explain why its tasks exist.
// The API already excluded hidden tasks, private edges and foreign parents.
export function inProject(tasks: ForestTask[], project: string) {
  if (!project) return tasks;
  const byId = new Map(tasks.map(t => [t.id, t]));
  const keep = new Set<string>();
  for (const row of tasks) {
    if (!row.projects.some(p => p.id === project)) continue;
    let current: ForestTask | undefined = row;
    while (current && !keep.has(current.id)) {
      keep.add(current.id);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
  }
  return tasks.filter(t => keep.has(t.id));
}

function pathsBetween(nodes: Node[], minX: number, maxX: number, selected?: string) {
  // The layout uses a half-column grid. One row contains all the root
  // cards, and at most one other row has an expanded card.
  const occupied = new Map<number, Set<number>>();
  const cards = new Map<number, Set<number>>();
  for (const node of nodes) {
    const group = markerSize(node,selected) === card ? cards : occupied;
    const row = group.get(node.y) ?? new Set<number>();
    row.add(node.x);
    group.set(node.y,row);
  }
  const grid = pitch.x/2;
  const clearance = card.width/2 + 18;
  function laneFor(x: number, y: number, side: number) {
    if (occupied.get(y)?.has(x)) x += side*grid;
    const row = cards.get(y);
    if (row) {
      if (row.has(x)) return x + side*clearance;
      if (row.has(x-grid)) return x-grid+clearance;
      if (row.has(x+grid)) return x+grid-clearance;
    }
    return x;
  }
  return function pathFor(start: Node, end: Node, kind?: ForestReference['type']) {
    const half = card.height/2;
    const a = markerSize(start,selected).height/2;
    const b = markerSize(end,selected).height/2;
    const sign = Math.sign(end.y-start.y);
    const steps = Math.abs(end.y-start.y)/pitch.y;
    const linked = kind === 'linked_session';
    const source = kind === 'source_session';
    if (!sign) {
      const direction = linked ? -1 : 1;
      const y = start.y + direction*half;
      const bend = y + direction*30;
      return 'M'+start.x+' '+(start.y+direction*a)+' V'+y+' C'+start.x+' '+bend+' '+end.x+' '+bend+
        ' '+end.x+' '+y+' V'+(end.y+direction*b);
    }
    const side = Math.sign(end.x-start.x) || (source || (kind === 'inherited_brief' && steps>1) ? -1 : 1);
    const port = (height: number) => !kind ? 0 : side * (height === half
      ? linked ? 72 : source ? 51 : 26
      : linked ? 5 : source ? 4 : 2);
    let x = start.x+port(a);
    let path = 'M'+x+' '+(start.y+sign*a)+' V'+(start.y+sign*half);
    // Keep each turn between the rows, with a separate lane for context.
    function cross(next: number, y: number) {
      const mid = y - sign*pitch.y/2;
      path += ' C'+x+' '+mid+' '+next+' '+mid+' '+next+' '+(y-sign*half);
      x = next;
    }
    if (steps>1) {
      const outside = side>0 ? maxX+clearance : minX-clearance;
      const anchor = start.x===end.x ? start.x+side*grid : end.x-side*grid;
      const shift = !kind ? -side*6 : linked ? 7 : source ? -4 : side*3;
      let lane: number | undefined;
      for (let step=1; step<steps; step++) {
        const y = start.y+step*sign*pitch.y;
        // Bound routing work on unusually long imported branches.
        const center = steps>64 ? outside : laneFor(anchor,y,side);
        if (center!==lane) {
          if (lane!==undefined) path += ' V'+(y-sign*(pitch.y-half));
          cross(center+shift,y);
          lane = center;
        }
        if (steps>64) break;
      }
      path += ' V'+(end.y-sign*(pitch.y-half));
    }
    cross(end.x+port(b),end.y);
    return path+' V'+(end.y-sign*b);
  };
}

export function makeModel(data: StatsForest, project: string, selected?: string) {
  const rows = inProject(data.tasks, project);
  const tasks = new Map(rows.map(t => [t.id, t]));
  const layout = layoutBranches(rows, data.references);
  const nodes: Node[] = [];
  let minX = Infinity, maxX = -Infinity, minY = 0, maxY = 0;
  let first: Node | undefined;
  for (const row of layout.nodes) {
    const task = tasks.get(row.id)!;
    const node = {task, depth: row.depth, x: row.x*pitch.x, y: row.y*pitch.y};
    nodes.push(node);
    minX = Math.min(minX,node.x);
    maxX = Math.max(maxX,node.x);
    minY = Math.min(minY,node.y);
    maxY = Math.max(maxY,node.y);
    if (!first || (first.task.completed && !task.completed) ||
      (first.task.completed === task.completed && task.updated_at > first.task.updated_at)) first = node;
  }
  const byId = new Map(nodes.map(n => [n.task.id,n]));
  const children = new Map<string, string[]>();
  const links = new Map<string, ForestReference[]>();
  const pathFor = pathsBetween(nodes,minX,maxX,selected);
  const wires: Wire[] = [];
  const incident = new Map<string, number[]>();
  function connect(from: string, to: string, reference?: ForestReference) {
    for (const id of [from,to]) {
      const indices = incident.get(id) ?? [];
      indices.push(wires.length);
      incident.set(id,indices);
    }
    const start = byId.get(from)!, end = byId.get(to)!;
    // Dense forests can have several dozen publications per task. Only
    // construct SVG paths for wires that actually enter the detailed view.
    let cached: string;
    wires.push({from,to,reference,get path() { return cached ??= pathFor(start,end,reference?.type); }});
  }
  for (const edge of layout.hierarchy) {
    const {from,to} = edge;
    const ids = children.get(from) ?? [];
    ids.push(to);
    children.set(from, ids);
    connect(from,to);
  }
  for (const reference of layout.references) {
    const {from,to} = reference;
    for (const id of [from,to]) {
      const related = links.get(id) ?? [];
      related.push(reference);
      links.set(id,related);
    }
    connect(from,to,reference);
  }
  const center = first ? (minX + maxX)/2 : 0;
  const width = (first ? maxX - minX : 0) + card.width + 100;
  const middle = (maxY+minY)/2;
  const height = maxY-minY + card.height + 76;
  return {nodes, byId, children, links, wires, incident, center, middle, width, height, first, counts: layout.counts, roots: layout.roots,
    references: layout.references};
}

export type Model = ReturnType<typeof makeModel>;

export function fit(model: Model, size: Size, initial = false): Camera {
  const zoom = Math.min(1.12, size.width/model.width, size.height/model.height);
  if (initial && zoom < .72 && model.first) {
    // Keep a readable local neighborhood when fitting thousands of tasks
    // would turn every label into a pixel. Fit remains available on demand.
    return {x: model.first.x, y: Math.abs(model.first.y) <= pitch.y ? 0 : model.first.y, zoom: .93};
  }
  return {x: model.center, y: model.middle, zoom};
}

export function scaleAt(camera: Camera, factor: number, anchor: Point, minimum: number): Camera {
  const zoom = Math.min(2, Math.max(Math.min(.25, minimum), camera.zoom * factor));
  return {zoom, x: camera.x + anchor.x * (1/camera.zoom - 1/zoom),
    y: camera.y + anchor.y * (1/camera.zoom - 1/zoom)};
}

export function clampCamera(view: Camera, model: Model): Camera {
  return {zoom:view.zoom, x: Math.min(model.center+model.width/2, Math.max(model.center-model.width/2,view.x)),
    y:Math.max(model.middle-model.height/2, Math.min(model.middle+model.height/2,view.y))};
}
