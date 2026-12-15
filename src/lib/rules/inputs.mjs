import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

export const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const byRef = (a, b) => compare(a.id, b.id) || a.revision - b.revision;
export const key = ref => ref.id + '@' + ref.revision;
export const ref = ({ id, revision }) => ({ id, revision });

function check(ok, code) {
  if (!ok) throw Object.assign(new TypeError(code), { code });
}

function record(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'INVALID_RECORD');
  // Unknown conditions must not turn a conditional rule into an unconditional one.
  check(Object.keys(value).every(k => keys.includes(k)), 'UNKNOWN_FIELD');
  return value;
}

function list(values, max) {
  check(Array.isArray(values) && values.length <= max, 'INVALID_LIST');
  return Array.from(values);
}

function identifier(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(value), 'INVALID_ID');
  return value;
}

function pinned(value) {
  check(Number.isSafeInteger(value.revision) && value.revision > 0, 'INVALID_REVISION');
  return { id: identifier(value.id), revision: value.revision };
}

const reference = value => pinned(record(value, ['id', 'revision']));

function distinctRefs(refs) {
  return [...new Map(refs.map(value => [key(value), value])).values()].sort(byRef);
}

function relative(value, pattern) {
  check(typeof value === 'string' && value.length <= 512 && value.isWellFormed(), 'INVALID_PATH');
  const name = pattern && value.endsWith('/**') ? value.slice(0, -3) : value;
  check(!/[\u0000-\u001f\u007f\\:*?\[\]{}]/u.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..'), 'INVALID_PATH');
  return value;
}

function paths(values, pattern = false) {
  const result = list(values, pattern ? 16 : 256).map(value => relative(value, pattern));
  check(!pattern || result.length > 0, 'EMPTY_CONDITION');
  return [...new Set(result)].sort(compare);
}

function node(value) {
  record(value, ['id', 'revision', 'projectId', 'status', 'mandatory', 'source', 'text',
    'children', 'paths', 'conflictsWith']);
  const identity = pinned(value);
  check(typeof value.mandatory === 'boolean', 'INVALID_MANDATORY');
  check(typeof value.source === 'string' && value.source.trim() && value.source.isWellFormed() &&
    value.source.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value.source), 'INVALID_SOURCE');
  check(typeof value.text === 'string' && value.text.length <= 65536 && value.text.trim() &&
    value.text.isWellFormed() && Buffer.byteLength(value.text) <= 65536, 'INVALID_TEXT');
  const children = distinctRefs(list(value.children === undefined ? [] : value.children, 32).map(reference));
  const conflicts = list(value.conflictsWith === undefined ? [] : value.conflictsWith, 32).map(identifier);
  check(!conflicts.includes(identity.id), 'SELF_CONFLICT');
  return {
    ...identity, projectId: value.projectId, source: value.source, mandatory: value.mandatory,
    text: value.text, children, paths: value.paths === undefined ? [] : paths(value.paths, true),
    conflictsWith: [...new Set(conflicts)].sort(compare),
  };
}

function review(value) {
  record(value, ['projectId', 'winner', 'loser', 'reviewId']);
  const winner = reference(value.winner), loser = reference(value.loser);
  check(winner.id !== loser.id, 'INVALID_OVERRIDE');
  return { winner, loser, reviewId: identifier(value.reviewId) };
}

export function normalize(input) {
  record(input, ['projectId', 'bindings', 'nodes', 'paths', 'maxBytes', 'overrides']);
  const projectId = identifier(input.projectId);
  const { maxBytes = 8192, overrides = [] } = input;
  check(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= 1048576, 'INVALID_BUDGET');
  const local = value => identifier(value?.projectId) === projectId;
  const bindings = distinctRefs(list(input.bindings, 256).filter(local)
    .map(value => pinned(record(value, ['projectId', 'id', 'revision']))));
  const reviews = list(overrides, 256).filter(local).map(review)
    .sort((a, b) => byRef(a.winner, b.winner) || byRef(a.loser, b.loser) || compare(a.reviewId, b.reviewId));
  const index = new Map();
  for (const value of list(input.nodes, 256)) {
    if (value?.projectId !== null && !local(value)) continue;
    if (value.status !== 'published') continue;
    const rule = node(value);
    const previous = index.get(key(rule));
    check(!previous || JSON.stringify(previous) === JSON.stringify(rule), 'AMBIGUOUS_REVISION');
    index.set(key(rule), rule);
  }
  return { projectId, bindings, index, overrides: reviews, maxBytes,
    paths: input.paths == null ? null : paths(input.paths) };
}
