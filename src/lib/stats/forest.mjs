// Rows run from future work at the top to completed work near the bottom.
// Unclassified work has its own band, outside that progression.
const bands = new Map([
  ['planned', 0], ['active', 1], ['blocked', 1], ['completed', 2], ['unclassified', 3],
]);
const types = new Set(['inherited_brief', 'cited_decision', 'source_session', 'dependency', 'linked_session', 'task_bridge']);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const validId = id => typeof id === 'string' && id.trim().length > 0;

function indexTasks(tasks) {
  const visible = new Set();
  for (const task of tasks) {
    if (!validId(task?.id)) throw new TypeError('Each task needs a nonempty string ID.');
    visible.add(task.id);
  }
  const byId = new Map();
  for (const { id, title = '', parent_id, completed, status } of tasks) {
    if (typeof title !== 'string' || (parent_id != null && !validId(parent_id)) ||
        (completed !== undefined && typeof completed !== 'boolean') ||
        (status != null && !bands.has(status)) || (completed === false && status === 'completed')) {
      throw new TypeError('Invalid task title, parent or status.');
    }
    // Retain only the visible projection. Never echo an absent parent ID.
    const parent = visible.has(parent_id) ? parent_id : null;
    const state = completed ? 'completed' : status ?? 'unclassified';
    const prior = byId.get(id);
    if (prior && (prior.title !== title || prior.parent_id !== parent || prior.status !== state)) {
      throw new TypeError('Duplicate task ID with conflicting visible fields.');
    }
    if (!prior) byId.set(id, { id, title, parent_id: parent, status: state });
  }
  return byId;
}

function compareEdges(a, b) {
  return compare(a.from, b.from) || compare(a.to, b.to) || compare(a.type, b.type) ||
    compare(a.revision ?? 0, b.revision ?? 0);
}

function visibleReferences(references, byId) {
  const edges = [];
  for (const edge of references) {
    if (!validId(edge?.from) || !validId(edge.to)) throw new TypeError('Invalid context reference endpoints.');
    const { from, to, type, revision = null } = edge;
    if (!byId.has(from) || !byId.has(to)) continue;
    if (!types.has(type) || (revision !== null && (!Number.isSafeInteger(revision) || revision < 1))) {
      throw new TypeError('Invalid context reference type or revision.');
    }
    // Explicit session links are undirected. Preserve the orientation of
    // every other kind, including two opposing dependencies.
    if (type === 'linked_session' && compare(from, to) > 0) {
      edges.push({ from: to, to: from, type, revision });
    } else {
      edges.push({ from, to, type, revision });
    }
  }
  edges.sort(compareEdges);
  return edges.filter((edge, index) => index === 0 || compareEdges(edge, edges[index - 1]) !== 0);
}

/**
 * Layout for an already-authorized, server-filtered snapshot. No persistence,
 * permission checks or lookup of missing IDs. Coordinates are in grid cells.
 */
export function layoutForest(tasks, references = []) {
  if (!Array.isArray(tasks) || !Array.isArray(references)) {
    throw new TypeError('Expected arrays of tasks and context references.');
  }
  const byId = indexTasks(tasks);
  const children = new Map();
  const roots = [];
  for (const id of [...byId.keys()].sort(compare)) {
    const parent = byId.get(id).parent_id;
    if (parent === null) roots.push(id);
    else {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(id);
    }
  }

  const nodes = [];
  const hierarchy = [];
  const counts = { total: byId.size, completed: 0, active: 0, blocked: 0, planned: 0, unclassified: 0 };
  const levels = [0, 0, 0, 0];
  const heights = [0, 0, 0, 0];
  let column = 0;
  for (const root of roots) {
    // Explicit entry/exit frames avoid the JS call stack on deep hierarchies.
    const stack = [{ id: root, depth: 0, exit: false }];
    while (stack.length) {
      const { id, depth, exit } = stack.pop();
      const node = byId.get(id);
      const band = bands.get(node.status);
      const branch = children.get(id);
      if (exit) {
        levels[band]--;
        if (!branch) column++;
        // Each leaf owns one column. Center its ancestors over their leaf spans.
        node.x = (node.x + column - 1) / 2;
        continue;
      }
      node.depth = depth;
      node.x = column;
      node.y = levels[band]++;
      heights[band] = Math.max(heights[band], levels[band]);
      nodes.push(node);
      counts[node.status]++;
      if (node.parent_id !== null) hierarchy.push({ from: node.parent_id, to: id, type: 'parent' });
      stack.push({ id, depth, exit: true });
      if (branch) {
        for (let i = branch.length - 1; i >= 0; i--) {
          stack.push({ id: branch[i], depth: depth + 1, exit: false });
        }
      }
    }
    column++; // Leave a column between independent trees.
  }
  // Each node has at most one parent. Any unreachable component has a cycle.
  if (nodes.length !== byId.size) throw new TypeError('Task parent links contain a cycle.');
  let rows = 0;
  const bottoms = heights.map(height => (rows += height) - 1);
  for (const node of nodes) node.y = bottoms[bands.get(node.status)] - node.y;
  return { roots, nodes, hierarchy, references: visibleReferences(references, byId), counts };
}
