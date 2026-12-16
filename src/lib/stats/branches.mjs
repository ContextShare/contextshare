import { layoutForest } from './forest.mjs';

// Fit this row as close as possible to its parents while preserving preorder.
// For x[i] = i + offset[i], a gap of at least one cell means offsets must be
// nondecreasing. Pool adjacent out-of-order offsets until their means agree
// with that order. Each block enters and leaves the stack at most once.
function placeRow(row, byId, left, width) {
  if (!row.length) return;
  if (row.length === 1) {
    row[0].x = byId.get(row[0].parent_id).x;
    return;
  }
  const blocks = [];
  for (let i = 0; i < row.length; i++) {
    const block = { sum: byId.get(row[i].parent_id).x - i, count: 1 };
    while (blocks.length) {
      const prior = blocks.at(-1);
      if (prior.sum / prior.count <= block.sum / block.count) break;
      blocks.pop();
      block.sum += prior.sum;
      block.count += prior.count;
    }
    blocks.push(block);
  }
  const right = left + width - row.length;
  let i = 0;
  for (const { sum, count } of blocks) {
    const offset = Math.max(left, Math.min(right, Math.round(2 * sum / count) / 2));
    const end = i + count;
    for (; i < end; i++) row[i].x = i + offset;
  }
}

/** Signed-depth layout of one authorized snapshot. Roots share the baseline. */
export function layoutBranches(tasks, references = []) {
  // Reuse validation, cycle detection and the same filtered edge projection.
  // Every call owns its fresh nodes, in contiguous preorder per tree.
  const result = layoutForest(tasks, references);
  const byId = new Map();
  const { nodes } = result;
  let left = 0;
  for (let i = 0; i < nodes.length;) {
    const root = nodes[i++];
    const levels = [];
    let width = 1;
    byId.set(root.id, root);
    while (i < nodes.length && nodes[i].depth > 0) {
      const node = nodes[i++];
      byId.set(node.id, node);
      const done = node.status === 'completed';
      node.y = done ? node.depth : -node.depth;
      const level = levels[node.depth] ??= [[], []];
      const row = level[done ? 1 : 0];
      width = Math.max(width, row.push(node));
    }
    // Opposite sides and different depths can use the same columns. The
    // busiest signed row is both a lower bound and the exact required width.
    root.x = left + (width - 1) / 2;
    root.y = 0;
    for (let depth = 1; depth < levels.length; depth++) {
      for (const row of levels[depth]) placeRow(row, byId, left, width);
    }
    left += width + 1;
    byId.clear();
  }
  return result;
}
