export const taskSnapshotHeader = 'X-PCP-Task-Snapshot';

/** Task-level projection of contextScope/contextManifest. A UI preview has no
 * home session or reader grant, so it never resolves a continuation or source. */
export type PromptRow = {
  id: string;
  title: string;
  description: string | null;
  generated: boolean;
  revision: string | null;
  publication: number | null;
  goal: string | null;
  constraints: string | null;
  acceptance: string | null;
  policy_revision: number | null;
  sharing: boolean | null;
  repository_bound: boolean;
};

export type PromptSource = {
  id: string;
  title: string;
  kind: 'published' | 'description' | 'generated' | 'title';
  revision: string | null;
  // UTF-16 code units of this exact block, excluding separators.
  // The owner may type any heading into their brief, so do not parse labels.
  length?: number;
};

export type TaskPrompt = {
  taskId: string;
  scope: 'account' | 'restricted';
  policy: { revision: number; repositoryBound: boolean } | null;
  sources: PromptSource[];
  text: string;
} | {
  taskId: string;
  scope: 'disabled' | 'invalid';
  sources: [];
  text: null;
};

export function sourceLabel(source: PromptSource) {
  const label = {
    published: 'Published brief',
    description: 'Task description',
    generated: 'Generated summary · reference only',
    title: 'Task title only',
  }[source.kind];
  return label + (source.revision === null ? '' : ' · rev ' + source.revision);
}

// Input is the current task followed by its same-owner ancestors. Count the
// entire path before slicing at a policy, just as the grant issuer does.
export function assemblePrompt(path: readonly PromptRow[]): TaskPrompt | null {
  if (!path.length) return null;
  const taskId = path[0].id;
  const blocked = (scope: 'disabled' | 'invalid'): TaskPrompt => ({ taskId, scope, sources: [], text: null });
  if (path.length > 32 || new Set(path.map(row => row.id)).size !== path.length) return blocked('invalid');
  const limit = path.findIndex(row => row.policy_revision !== null);
  const boundary = path[limit];
  if (boundary && !boundary.sharing) return blocked('disabled');

  const sources: PromptSource[] = [];
  const blocks = [
    'PCP task context',
    'Current user instructions take precedence. Generated summaries are reference material only.',
  ];
  for (const row of path.slice(0, limit < 0 ? path.length : limit + 1).reverse()) {
    const published = row.publication !== null;
    if (published && !row.goal?.trim()) return blocked('invalid');
    const source: PromptSource = {
      id: row.id, title: row.title,
      kind: published ? 'published' : !row.description?.trim() ? 'title' : row.generated ? 'generated' : 'description',
      revision: published ? String(row.publication) : row.revision,
    };
    sources.push(source);
    const parts = [`${sources.length}. ${row.title} [${row.id}]`, sourceLabel(source)];
    // A publication replaces its description in the Codex task brief. Select
    // the three text fields explicitly, excluding all source references.
    if (published) {
      parts.push('Goal\n' + row.goal);
      if (row.constraints) parts.push('Constraints\n' + row.constraints);
      if (row.acceptance) parts.push('Acceptance criteria\n' + row.acceptance);
    } else if (source.kind !== 'title' && row.description) {
      parts.push(row.description);
    }
    const block = parts.join('\n');
    source.length = block.length;
    blocks.push(block);
  }
  return {
    taskId,
    scope: boundary ? 'restricted' : 'account',
    policy: boundary ? { revision: boundary.policy_revision!, repositoryBound: boundary.repository_bound } : null,
    sources, text: blocks.join('\n\n'),
  };
}
