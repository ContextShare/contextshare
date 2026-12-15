import { byRef, compare, key, ref, sha256 } from './inputs.mjs';

function merge(scopes, id, paths) {
  // null denotes an unrestricted route from an explicit project binding.
  if (!scopes.has(id) || paths === null) scopes.set(id, paths && new Set(paths));
  else if (scopes.get(id) !== null) for (const path of paths) scopes.get(id).add(path);
}

function matches(path, pattern) {
  return pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern;
}

export function select({ index, bindings, paths }, report) {
  const done = new Set(), visiting = new Set(), ordered = [];
  if (!bindings.length) report.unresolved.push({ reason: 'unbound-project' });

  // Walk only pinned, reachable revisions. A missing or unpublished target
  // gives no information about other projects or older revisions.
  function visit(target) {
    const id = key(target);
    if (done.has(id)) return;
    if (visiting.has(id)) {
      report.conflicts.push({ ...target, reason: 'cycle' });
      return;
    }
    const rule = index.get(id);
    if (!rule) report.unresolved.push({ ...target, reason: 'unavailable-revision' });
    else {
      visiting.add(id);
      for (const child of rule.children) visit(child);
      visiting.delete(id);
      ordered.push(rule);
    }
    done.add(id);
  }
  for (const target of bindings) visit(target);
  report.manifest.revisions = [...ordered].sort(byRef).map(rule => ({
    ...ref(rule), sha256: sha256(JSON.stringify(rule)),
  }));

  // Parents precede children. Conditions on the same branch must match
  // the same file. Multiple routes to a node form a union.
  const scopes = new Map(bindings.map(target => [key(target), null]));
  const selected = [];
  for (const rule of ordered.reverse()) {
    let scope = scopes.get(key(rule));
    if (scope === undefined) {
      report.skipped.push({ ...ref(rule), reason: 'parent-unmatched' });
      continue;
    }
    if (rule.paths.length) {
      if (paths === null) {
        report.unresolved.push({ ...ref(rule), reason: 'unknown-paths' });
        continue;
      }
      scope = new Set([...(scope ?? paths)].filter(path => rule.paths.some(pattern => matches(path, pattern))));
      if (!scope.size) {
        report.skipped.push({ ...ref(rule), reason: 'path-miss' });
        continue;
      }
    }
    for (const target of rule.children) merge(scopes, key(target), scope);
    const layer = scope !== null ? 2 : rule.projectId === null ? 0 : 1;
    selected.push({ rule, layer, path: scope === null ? null : [...scope].sort(compare)[0] });
  }
  return selected.sort((a, b) => a.layer - b.layer || byRef(a.rule, b.rule));
}

const pairKey = (a, b) => [key(a), key(b)].sort(compare).join('|');

export function resolve(selected, overrides, report) {
  const rules = selected.map(entry => entry.rule);
  const pairs = new Map();
  for (const [i, left] of rules.entries()) {
    for (const right of rules.slice(i + 1)) {
      if (left.id === right.id) {
        report.conflicts.push({ left: ref(left), right: ref(right), reason: 'revision-conflict' });
      } else if (left.conflictsWith.includes(right.id) || right.conflictsWith.includes(left.id)) {
        pairs.set(pairKey(left, right), { left: ref(left), right: ref(right) });
      }
    }
  }

  // The caller verifies the reviewer's authority. Only exact, reviewed
  // revision pairs can remove an optional rule from this preview.
  const reviewed = new Map(), disputed = new Set();
  for (const review of overrides) {
    const id = pairKey(review.winner, review.loser);
    if (!pairs.has(id)) report.unresolved.push({ ...review, reason: 'stale-override' });
    else if (reviewed.has(id)) disputed.add(id);
    else reviewed.set(id, review);
  }
  const mandatory = new Set(rules.filter(rule => rule.mandatory).map(key));
  const winners = new Set(), removed = new Set();
  for (const [id, pair] of pairs) {
    if (disputed.has(id)) {
      report.conflicts.push({ ...pair, reason: 'ambiguous-override' });
      continue;
    }
    const review = reviewed.get(id);
    if (!review) {
      report.conflicts.push({ ...pair, reason: 'review-required' });
      continue;
    }
    const loser = key(review.loser), winner = key(review.winner);
    if (mandatory.has(loser)) {
      report.conflicts.push({ ...pair, reason: 'mandatory-override' });
    } else if (removed.has(winner) || winners.has(loser) || removed.has(loser)) {
      report.conflicts.push({ ...pair, reason: 'ambiguous-override' });
    } else {
      winners.add(winner);
      removed.add(loser);
      report.skipped.push({ ...review.loser, reason: 'overridden', by: review.winner, reviewId: review.reviewId });
    }
  }
  // A winner that displaced a rule must survive the byte budget.
  return selected.filter(({ rule }) => !removed.has(key(rule))).map(entry => ({
    ...entry, required: entry.rule.mandatory || winners.has(key(entry.rule)),
  }));
}
