import { pathsBetween } from './routing';
import { layoutBranches } from '@/lib/stats/branches.mjs';
import type { ForestReference, ForestTask, StatsForest } from '@/lib/stats-forest';

export const card = {width: 196, height: 72};
export const point = {width: 24, height: 24};
export const pitch = {x: 56, y: 104};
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
  task_bridge: 'Approved L2 bridge',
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

// Make room only along the selected point's band. Keep its center and
// every other generation anchored. Rebuild from source coordinates on close.
function expand(nodes: Node[], active: Node) {
  if (!active.depth) return;
  const group = nodes.filter(n => n.depth === active.depth && n.task.completed === active.task.completed)
    .sort((a,b) => a.x-b.x);
  const at = group.indexOf(active);
  for (const sign of [-1,1]) {
    let prev = active;
    for (let i=at+sign; i>=0 && i<group.length; i+=sign) {
      const node = group[i];
      const gap = prev===active ? card.width/2+point.width/2+18 :
        Math.abs(node.y-prev.y) >= .48*pitch.y ? pitch.x/2 : pitch.x;
      if (sign*(node.x-prev.x) >= gap) break;
      node.x = prev.x + sign*gap;
      prev = node;
    }
  }
}

export function makeModel(data: StatsForest, project: string, selected?: string) {
  // A project filter can hide a recorded descendant of a visible parent.
  const parents = new Map(data.tasks.map(t => [t.id,t.parent_id]));
  const recordedBelow = new Map<string,string>();
  for (const t of data.tasks) {
    if (!t.session_count && !t.binding?.direct) continue;
    let parent = t.parent_id;
    while (parent && !recordedBelow.has(parent)) {
      recordedBelow.set(parent,t.id);
      parent = parents.get(parent) ?? null;
    }
  }
  const rows = inProject(data.tasks, project);
  const tasks = new Map(rows.map(t => [t.id, t]));
  const layout = layoutBranches(rows, data.references, { compact: true });
  const nodes: Node[] = [];
  let first: Node | undefined, root: Node | undefined, firstRoot: Node | undefined;
  for (const row of layout.nodes) {
    const task = tasks.get(row.id)!;
    const node = {task, depth: row.depth, x: row.x*pitch.x, y: row.y*pitch.y};
    nodes.push(node);
    if (!node.depth) root = node;
    if (!first || (first.task.completed && !task.completed) ||
      (first.task.completed === task.completed && task.updated_at > first.task.updated_at)) {
      first = node;
      firstRoot = root;
    }
  }
  const byId = new Map(nodes.map(n => [n.task.id,n]));
  const active = selected && byId.get(selected);
  if (active) expand(nodes,active);
  let minX = Infinity, maxX = -Infinity, minY = 0, maxY = 0;
  const size = (n: Node) => markerSize(n,selected);
  for (const node of nodes) {
    const {width,height} = size(node);
    minX = Math.min(minX,node.x-width/2);
    maxX = Math.max(maxX,node.x+width/2);
    minY = Math.min(minY,node.y-height/2);
    maxY = Math.max(maxY,node.y+height/2);
  }
  const children = new Map<string, string[]>();
  const links = new Map<string, ForestReference[]>();
  const pathFor = pathsBetween(nodes,size,minX,maxX);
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
  const width = (first ? maxX - minX : card.width) + 44;
  const middle = (maxY+minY)/2;
  const height = maxY-minY + 56;
  return {nodes, byId, children, recordedBelow, links, wires, incident, center, middle, width, height, first, firstRoot, counts: layout.counts, roots: layout.roots,
    references: layout.references};
}

export type Model = ReturnType<typeof makeModel>;

export function fit(model: Model, size: Size, initial = false): Camera {
  const zoom = Math.min(1.12, size.width/model.width, size.height/model.height);
  if (initial && zoom < .72 && model.first) {
    // Keep a readable local neighborhood when fitting thousands of tasks
    // would turn every label into a pixel. Fit remains available on demand.
    if (size.width < 600 && model.firstRoot) {
      const root = model.firstRoot;
      let top = -card.height/2, bottom = card.height/2, radius = card.width/2;
      for (const id of model.children.get(root.task.id) ?? []) {
        const child = model.byId.get(id)!;
        top = Math.min(top,child.y-point.height/2);
        bottom = Math.max(bottom,child.y+point.height/2);
        radius = Math.max(radius,Math.abs(child.x-root.x)+point.width/2);
      }
      // Keep the root legible when a wide fan needs panning, but always
      // leave both ends of the first generation within a short viewport.
      const horizontal = Math.max(.86,size.width/(2*radius+32));
      return {x:root.x, y:(top+bottom)/2, zoom:Math.min(1.05,horizontal,
        size.height/(bottom-top+12),size.width/(card.width+16))};
    }
    return {x: model.first.x, y: model.first.depth === 1 ? model.first.y/2 : model.first.y, zoom: .93};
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
