import { previewRules, type RuleNode } from './index.mjs';
import { ruleHash, ruleTextIssue, validFile } from './guard.mjs';
import type { RuleEntry, RuleResolution, RuleRevision, RuleSelection } from './library-contract';

export type Snapshot = Pick<RuleEntry, 'latest' | 'active'>;

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const source = (r: RuleRevision) => r.source?.path ?? r.title;
const layer = (r: RuleRevision) => r.taskId !== null ? 3 : r.kind === 'shared' ? 0 : r.paths.length ? 2 : 1;

// The database has already intersected project, task, account and policy.
// The component only selects pinned nodes. Never let its input establish access.
export function resolveLibrary(input: RuleSelection, snapshots: Snapshot[], ancestry: string[], budget = 1048576): RuleResolution {
  const paths = input.paths === null ? null : [...new Set(input.paths)].sort(compare);
  const issues = new Set<string>();
  const active = snapshots.filter(row => row.active).map(row => row.active!);
  const ordered = (a: RuleRevision, b: RuleRevision) => layer(a) - layer(b)
    || ancestry.indexOf(a.taskId ?? '') - ancestry.indexOf(b.taskId ?? '')
    || Math.min(...a.paths.map(path => path.split('/').length), 0xffff)
      - Math.min(...b.paths.map(path => path.split('/').length), 0xffff)
    || compare(a.paths[0] ?? '', b.paths[0] ?? '')
    || compare(source(a), source(b)) || compare(a.id, b.id);
  const rules: RuleEntry[] = snapshots.map(s => ({ ...s, match: 'inactive' as const, matchedPath: null }))
    .sort((a, b) => ordered(a.active ?? a.latest, b.active ?? b.latest));
  if (active.length > 256) issues.add('too-many-rules');
  if (paths && (paths.length > 256 || !paths.every(p => validFile(p)))) issues.add('invalid-paths');
  for (const r of active) {
    if (r.state !== (r.kind === 'addition' ? 'published' : 'mirror') ||
        (r.taskId !== null && !ancestry.includes(r.taskId)) ||
        ruleHash(r.text) !== r.digest || ruleTextIssue(r.text) ||
        r.paths.length > 16 || !r.paths.every(p => validFile(p, true))) issues.add('integrity-failure');
  }
  // Stable opaque keys keep legacy project identifiers out of the engine's
  // identifier grammar. Source paths and titles remain plain text metadata.
  const projectId = 'project-' + ruleHash(input.projectId);
  let engine: string | null = null;
  if (active.length && issues.size === 0) {
    const nodes: RuleNode[] = active.map(r => ({
      id: r.id, revision: r.revision, projectId: r.kind === 'shared' ? null : projectId,
      source: source(r), status: 'published', mandatory: true, text: r.text,
      ...(r.paths.length ? { paths: r.paths } : {}),
    }));
    const report = previewRules({
      projectId, nodes, paths, bindings: nodes.map(({ id, revision }) => ({ projectId, id, revision })), maxBytes: budget,
    });
    engine = report.digest;
    for (const issue of [...report.unresolved, ...report.conflicts]) issues.add(issue.reason);
    for (const entry of rules) {
      if (!entry.active) continue;
      const match = report.matched.find(item => item.id === entry.active!.id);
      entry.match = match ? entry.active.taskId ? 'task' : match.reason
        : entry.active.paths.length && paths === null ? 'unresolved' : 'miss';
      entry.matchedPath = match?.path ?? null;
    }
  }
  const included = rules.filter(r => !['miss', 'unresolved', 'inactive'].includes(r.match)).map(r => r.active!);
  // A project may reference an identical shared revision more than once.
  // Keep every match explainable but render identical Markdown only once.
  const text = issues.size ? null : [...new Map(included.map(r => [r.digest, r.text])).values()].join('\n\n');
  const digest = ruleHash(JSON.stringify({
    version: 1, project: input.projectId, task: input.taskId, ancestry, engine, paths,
    order: included.map(r => [r.id, r.revision, r.digest]), issues: [...issues], text: text && ruleHash(text),
  }));
  return { ...input, paths, rules, text, digest, bytes: text ? Buffer.byteLength(text) : 0, issues: [...issues] };
}
