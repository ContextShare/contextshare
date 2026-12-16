import { layoutBranches } from '@/lib/stats/branches.mjs';
import type { ForestReference, ForestTask, StatsForest } from '@/lib/stats-forest';

export const card = {width: 196, height: 72};
export const pitch = {x: 244, y: 144};
export type Point = {x: number; y: number};
export type Size = {width: number; height: number};
export type Camera = Point & {zoom: number};
export type Node = Point & {task: ForestTask; depth: number};
type Wire = {from: string; to: string; path: string; reference?: ForestReference};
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

function pathFor(start: Point, end: Point, context: boolean) {
  const half = card.height / 2;
  const sign = Math.sign(end.y-start.y);
  const dy = Math.abs(end.y-start.y);
  const side = end.x < start.x ? -1 : 1;
  if (!sign) {
    // Siblings and cross-root references arc into the empty row gutter.
    const y = start.y - half;
    const top = y - 42;
    return `M${start.x} ${y} C${start.x} ${top} ${end.x} ${top} ${end.x} ${y}`;
  }
  const fromY = start.y + half * sign;
  const toY = end.y - half * sign;
  if (!context && dy === pitch.y) {
    const mid = (fromY+toY)/2;
    return `M${start.x} ${fromY} C${start.x} ${mid} ${end.x} ${mid} ${end.x} ${toY}`;
  }
  // A reopened descendant can cross the root row. Leave the parent at
  // its side. Route long transitions along the gap beside the cards.
  const offset = side * card.width / 2;
  const x = start.x + offset;
  const lane = x + side * (context ? 29 : 17);
  const y = end.y - sign * (half + 31);
  if (start.x === end.x) {
    return `M${x} ${start.y} C${lane + side*12} ${start.y} ${lane + side*12} ${end.y} ${x} ${end.y}`;
  }
  const bend = Math.min(16,dy/4);
  return `M${x} ${start.y} Q${lane} ${start.y} ${lane} ${start.y+sign*bend}` +
    ` L${lane} ${y-sign*bend} Q${lane} ${y} ${lane+side*bend} ${y}` +
    ` H${end.x-side*bend} Q${end.x} ${y} ${end.x} ${y+sign*bend} V${toY}`;
}

export function makeModel(data: StatsForest, project: string) {
  const rows = inProject(data.tasks, project);
  const tasks = new Map(rows.map(t => [t.id, t]));
  const layout = layoutBranches(rows, data.references);
  const nodes: Node[] = [];
  let minX = Infinity, maxX = -Infinity, maxY = 0;
  let first: Node | undefined;
  for (const row of layout.nodes) {
    const task = tasks.get(row.id)!;
    const node = {task, depth: row.depth, x: row.x*pitch.x, y: row.y*pitch.y};
    nodes.push(node);
    minX = Math.min(minX,node.x);
    maxX = Math.max(maxX,node.x);
    maxY = Math.max(maxY,Math.abs(node.y));
    if (!first || (first.task.completed && !task.completed) ||
      (first.task.completed === task.completed && task.updated_at > first.task.updated_at)) first = node;
  }
  const byId = new Map(nodes.map(n => [n.task.id,n]));
  const children = new Map<string, string[]>();
  const links = new Map<string, ForestReference[]>();
  const wires: Wire[] = [];
  for (const edge of layout.hierarchy) {
    const {from,to} = edge;
    const ids = children.get(from) ?? [];
    ids.push(to);
    children.set(from, ids);
    wires.push({from,to,path:pathFor(byId.get(from)!,byId.get(to)!,false)});
  }
  for (const reference of layout.references) {
    const {from,to} = reference;
    for (const id of [from,to]) {
      const related = links.get(id) ?? [];
      related.push(reference);
      links.set(id,related);
    }
    wires.push({from,to,reference,path:pathFor(byId.get(from)!,byId.get(to)!,true)});
  }
  const center = first ? (minX + maxX)/2 : 0;
  const width = (first ? maxX - minX : 0) + card.width + 100;
  const height = maxY*2 + card.height + 112;
  return {nodes, byId, children, links, wires, center, width, height, first, counts: layout.counts, roots: layout.roots,
    references: layout.references};
}

export type Model = ReturnType<typeof makeModel>;

export function fit(model: Model, size: Size, initial = false): Camera {
  const zoom = Math.min(1.12, size.width/model.width, size.height/model.height);
  if (initial && zoom < .63 && model.first) {
    // Keep a readable local neighborhood when fitting thousands of tasks
    // would turn every label into a pixel. Fit remains available on demand.
    return {x: model.first.x, y: Math.abs(model.first.y) <= pitch.y ? 0 : model.first.y, zoom: .85};
  }
  return {x: model.center, y: 0, zoom};
}

export function scaleAt(camera: Camera, factor: number, anchor: Point, minimum: number): Camera {
  const zoom = Math.min(2, Math.max(Math.min(.25, minimum), camera.zoom * factor));
  return {zoom, x: camera.x + anchor.x * (1/camera.zoom - 1/zoom),
    y: camera.y + anchor.y * (1/camera.zoom - 1/zoom)};
}

export function clampCamera(view: Camera, model: Model): Camera {
  return {zoom:view.zoom, x: Math.min(model.center+model.width/2, Math.max(model.center-model.width/2,view.x)),
    y:Math.max(-model.height/2, Math.min(model.height/2,view.y))};
}
