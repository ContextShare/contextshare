import { layoutBranches } from '@/lib/stats/branches.mjs';
import type { ForestReference, ForestTask, StatsForest } from '@/lib/stats-forest';

export const card = {width: 196, height: 72};
export const pitch = {x: 244, y: 126};
export type Point = {x: number; y: number};
export type Size = {width: number; height: number};
export type Camera = Point & {zoom: number};
export type Node = Point & {task: ForestTask; depth: number};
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

function pathsBetween(nodes: Node[], minX: number, maxX: number) {
  // Each row is on a half-pitch grid. Card centers in one row are at
  // least one pitch apart, so a free half-step is always a clear lane.
  const occupied = new Map<number,Set<number>>();
  for (const node of nodes) {
    const row = occupied.get(node.y) ?? new Set<number>();
    row.add(node.x);
    occupied.set(node.y,row);
  }

  return function pathFor(start: Point, end: Point, kind?: ForestReference['type']) {
    const half = card.height / 2;
    const sign = Math.sign(end.y-start.y);
    const steps = Math.abs(end.y-start.y) / pitch.y;
    const linked = kind === 'linked_session';
    const shift = linked ? 10 : kind === 'source_session' ? -10 : 0;
    if (!sign) {
      const direction = linked ? -1 : 1;
      const y = start.y + direction * half;
      const bend = y + direction * 39;
      return `M${start.x} ${y} C${start.x} ${bend} ${end.x} ${bend} ${end.x} ${y}`;
    }
    const fromY = start.y + half * sign;
    const same = start.x === end.x;
    const side = same ? (kind === 'source_session' || (kind === 'inherited_brief' && steps>1) ? -1 : 1)
      : Math.sign(end.x-start.x);
    if (steps===1 && kind && same) {
      const x = start.x+side*card.width/2;
      const lane = x+side*(linked ? 25 : 36);
      return `M${x} ${start.y+shift} C${lane} ${start.y+shift} ${lane} ${end.y+shift} ${x} ${end.y+shift}`;
    }

    // Short context links use their own ports on the top and bottom of
    // a card. In particular, a half-column step must never turn back on
    // itself. Longer links cross the intervening rows in free lanes.
    const offset = !kind ? 0 : side*(linked ? 72 : kind === 'source_session' ? 51 : steps>1 ? 44 : 26);
    const port = end.x + offset;
    let x = start.x + offset;
    let path = `M${x} ${fromY}`;
    function cross(next: number, y: number) {
      const mid = y - sign*pitch.y/2;
      path += ` C${x} ${mid} ${next} ${mid} ${next} ${y-sign*half}`;
      x = next;
    }
    if (steps>1) {
      // A corrupt or imported hierarchy can exceed the normal grant
      // depth. Route the occasional very long jump outside the grid.
      const outside = side>0 ? maxX + pitch.x/2 : minX - pitch.x/2;
      const anchor = same ? start.x+side*pitch.x/2 : end.x-side*pitch.x/2;
      const notch = kind ? shift*.8+side*5 : -side*9;
      let lane: number | undefined;
      for (let step=1; step<steps; step++) {
        const y = start.y + step*sign*pitch.y;
        const center = steps > 64 ? outside :
          occupied.get(y)?.has(anchor) ? anchor+side*pitch.x/2 : anchor;
        if (center!==lane) {
          if (lane!==undefined) path += ` V${y-sign*(pitch.y-half)}`;
          cross(center+notch,y);
          lane = center;
        }
        if (steps>64) break;
      }
      path += ` V${end.y-sign*(pitch.y-half)}`;
    }
    cross(port,end.y);
    return path;
  };
}

export function makeModel(data: StatsForest, project: string) {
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
  const pathFor = pathsBetween(nodes,minX,maxX);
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
