import { card, markerSize, type Camera, type Model, type Node, type Point, type Size } from './model';

export function sceneFor(model: Model, camera: Camera, size: Size) {
  const width = size.width/(2*camera.zoom);
  const height = size.height/(2*camera.zoom);
  const onScreen = (n: Node) => Math.abs(n.x-camera.x) <= width && Math.abs(n.y-camera.y) <= height;
  // Keep a margin so nodes approaching the edge of the screen do not flash.
  const near = model.nodes.length < 400 ? model.nodes :
    model.nodes.filter(n => Math.abs(n.x-camera.x) <= width+card.width &&
      Math.abs(n.y-camera.y) <= height+card.height);
  const visible = near.filter(onScreen);
  const ids = new Set(visible.map(n => n.task.id));
  const overview = near.length >= 400;
  return {near, visible, ids, overview};
}

// Adjacency makes ordinary pans proportional to the visible neighborhoods.
// A wire joining two of them must only be drawn once.
export function wireIndices(model: Model, nodes: Node[]) {
  if (nodes.length === model.nodes.length) return model.wires.keys();
  const seen = new Set<number>();
  for (const node of nodes) {
    for (const index of model.incident.get(node.task.id) ?? []) seen.add(index);
  }
  return seen.values();
}

export function hitTask(nodes: Node[], camera: Camera, size: Size, point: Point, selected?: string) {
  const x = camera.x + (point.x - size.width/2)/camera.zoom;
  const y = camera.y + (point.y - size.height/2)/camera.zoom;
  let nearest: Node | undefined;
  let best = Infinity;
  for (const n of nodes) {
    const dx = Math.abs(n.x-x), dy = Math.abs(n.y-y);
    const shape = markerSize(n,selected);
    if (dx > Math.max(shape.width/2,8/camera.zoom) || dy > Math.max(shape.height/2,8/camera.zoom)) continue;
    const distance = dx*dx + dy*dy;
    if (distance < best) {best = distance; nearest = n;}
  }
  return nearest;
}
