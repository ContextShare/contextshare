import { layoutForest } from './forest.mjs';

// Successive entries, including the wraparound, are at least 48 apart.
const unmeasuredOffsets = [14, 87, 25, 97, 3, 76];

function readRounds(tasks) {
  const rounds = new Map();
  for (const { id, round_count: count = null } of tasks) {
    if (count !== null && (!Number.isSafeInteger(count) || count < 0)) {
      throw new TypeError('Cannot lay out compact task branches because the round count must be a nonnegative integer or null.');
    }
    if (rounds.has(id) && rounds.get(id) !== count) {
      throw new TypeError('Cannot lay out compact task branches because one task has conflicting round counts.');
    }
    rounds.set(id, count);
  }
  return rounds;
}

// A row spans one vertical unit. Leave the next unit empty so even a long
// branch stays clear of the next generation. Keep the first observed height
// exact and stagger ties within a third of the gap to adjacent measurements.
function stagger(row, rounds) {
  const heights = row.map(({ id }) => {
    const count = rounds.get(id);
    return count === null ? null : Math.min(count, 100);
  });
  const measured = [...new Set(heights)].filter(n => n !== null).sort((a, b) => a - b);
  const ties = new Map();
  for (let i = 0; i < measured.length; i++) {
    const n = measured[i];
    const low = i ? (2 * n + measured[i - 1]) / 3 : 0;
    const high = i + 1 < measured.length ? (2 * n + measured[i + 1]) / 3 : 100;
    const offsets = [n];
    if (n > low) offsets.push(Math.max(low, n - 12));
    if (n < high) offsets.push(Math.min(high, n + 12));
    ties.set(n, { index: 0, offsets });
  }

  let missing = 0, previous;
  for (let i = 0; i < row.length; i++) {
    const node = row[i];
    const tie = ties.get(heights[i]);
    // Alternate unmeasured tasks across the band in stable preorder. These
    // offsets are geometric only and never become measurements in the result.
    const offset = tie ? tie.offsets[tie.index++ % tie.offsets.length]
      : row.length === 1 ? 50 : unmeasuredOffsets[missing++ % unmeasuredOffsets.length];
    node.y = Math.sign(node.y) * (2 * node.depth - 1 + offset / 100);
    // At 56 x 104 pixels per cell, 0.48 vertical units clear a 48px target.
    // Two half-steps already give a full column, so only the previous point
    // can conflict. A half-step also leaves a gap between 24px markers.
    if (i) node.x = row[i - 1].x + (Math.abs(offset - previous) >= 48 ? 0.5 : 1);
    previous = offset;
  }
}

// Fit each row to its parents while preserving its minimum gaps. The initial
// x values encode those gaps, so any nondecreasing sequence of added offsets
// works. Pool out-of-order offsets until their means agree with that order.
// Each block enters and leaves the stack at most once.
function placeRow(row, byId, left, span, precision) {
  if (!row.length) return;
  if (row.length === 1) {
    row[0].x = byId.get(row[0].parent_id).x;
    return;
  }
  const blocks = [];
  for (let i = 0; i < row.length; i++) {
    const block = { sum: byId.get(row[i].parent_id).x - row[i].x, count: 1 };
    while (blocks.length) {
      const prior = blocks.at(-1);
      if (prior.sum / prior.count <= block.sum / block.count) break;
      blocks.pop();
      block.sum += prior.sum;
      block.count += prior.count;
    }
    blocks.push(block);
  }
  const right = left + span - row.at(-1).x;
  let i = 0;
  for (const { sum, count } of blocks) {
    const offset = Math.max(left, Math.min(right, Math.round(precision * sum / count) / precision));
    const end = i + count;
    for (; i < end; i++) row[i].x += offset;
  }
}

/** Signed-depth layout of one authorized snapshot. Roots share the baseline. */
export function layoutBranches(tasks, references = [], { compact = false } = {}) {
  // Reuse validation, cycle detection and the same filtered edge projection.
  // Every call owns its fresh nodes, in contiguous preorder per tree.
  const result = layoutForest(tasks, references);
  const rounds = compact ? readRounds(tasks) : null;
  const byId = new Map();
  const { nodes } = result;
  let left = 0, previousRoot = -Infinity;
  for (let i = 0; i < nodes.length;) {
    const root = nodes[i++];
    const levels = [];
    let span = 0;
    byId.set(root.id, root);
    while (i < nodes.length && nodes[i].depth > 0) {
      const node = nodes[i++];
      byId.set(node.id, node);
      const done = node.status === 'completed';
      node.y = done ? node.depth : -node.depth;
      const level = levels[node.depth] ??= [[], []];
      const row = level[done ? 1 : 0];
      node.x = row.length;
      row.push(node);
    }
    // Opposite sides and different depths can use the same columns.
    for (let depth = 1; depth < levels.length; depth++) {
      for (const row of levels[depth]) {
        if (!row.length) continue;
        if (rounds) stagger(row, rounds);
        span = Math.max(span, row.at(-1).x);
      }
    }
    // At the compact scale, root labels need four columns of clearance.
    if (compact) left = Math.max(left, previousRoot + 4 - span / 2);
    root.x = left + span / 2;
    root.y = 0;
    previousRoot = root.x;
    for (let depth = 1; depth < levels.length; depth++) {
      for (const row of levels[depth]) placeRow(row, byId, left, span, compact ? 4 : 2);
    }
    left += span + (compact ? 1 : 2);
    byId.clear();
  }
  return result;
}
