import { describe, expect, it } from 'vitest';
import { linkedTaskPath, taskForest, type RuleTask, type TaskNode } from '../src/lib/rules/task-forest';
import { assemblePrompt, type PromptRow } from '../src/lib/rules/task-prompts';

function task(id: string, parentId: string | null = null): RuleTask {
  return { id, title: 'Task ' + id, parentId, completed: false };
}

function selectable(nodes: TaskNode[]): string[] {
  return nodes.flatMap(node => [...(node.matches ? [node.task.id] : []), ...selectable(node.children)]);
}

describe('Rules task hierarchy', () => {
  it('resolves one authorized link and expands the selected folder as well as its ancestors', () => {
    const tasks = [task('root'), task('branch', 'root'), task('deep', 'branch'), task('other')];
    expect(linkedTaskPath(tasks, ['branch'])).toEqual(['branch', 'root']);
    expect(linkedTaskPath(tasks, ['deep'])).toEqual(['deep', 'branch', 'root']);
    expect(linkedTaskPath(tasks, ['root'])).toEqual(['root']);
    for (const ids of [[], [''], ['hidden'], ['root', 'branch'], ['root', 'root'], ['root\0']]) {
      expect(linkedTaskPath(tasks, ids)).toBeNull();
    }
  });

  it('rejects an unverified or corrupt link path while keeping manual selections available', () => {
    const tasks = [task('alone', 'hidden'), task('cycle', 'cycle')];
    expect(linkedTaskPath(tasks, ['alone'])).toBeNull();
    expect(linkedTaskPath(tasks, ['cycle'])).toBeNull();
    expect(selectable(taskForest(tasks, ''))).toEqual(['alone', 'cycle']);
    const deep = Array.from({length: 33}, (_, i) => task(String(i), i ? String(i - 1) : null));
    expect(linkedTaskPath(deep, ['31'])).toHaveLength(32);
    expect(linkedTaskPath(deep, ['32'])).toBeNull();
  });

  it('keeps a separate selection for every ancestor and every sibling beyond the first 40', () => {
    const tasks = [task('root'), task('branch', 'root'),
      ...Array.from({ length: 65 }, (_, i) => task('child-' + i, 'branch'))];
    const all = taskForest(tasks, '');
    expect(selectable(all)).toEqual(tasks.map(t => t.id));
    const filtered = taskForest(tasks, 'CHILD-64');
    expect(filtered[0].task.id).toBe('root');
    expect(filtered[0].children[0].task.id).toBe('branch');
    expect(selectable(filtered)).toEqual(['child-64']);
    expect(taskForest(tasks, 'no results')).toEqual([]);
  });

  it('makes all visible roots reachable even if the parent chain is incomplete or corrupt', () => {
    const tasks = [task('alone', 'missing'), task('loop', 'loop'), task('a', 'b'), task('b', 'a')];
    expect(selectable(taskForest(tasks, ''))).toEqual(['alone', 'loop', 'a', 'b']);
    expect(selectable(taskForest(tasks, 'task a'))).toEqual(['alone', 'a']);
    expect(taskForest([], '')).toEqual([]);
  });
});

function row(id: string, overrides: Partial<PromptRow> = {}): PromptRow {
  return {
    id, title: 'Task ' + id, revision: '17', description: 'Description ' + id, generated: false,
    publication: null, goal: null, constraints: null, acceptance: null,
    policy_revision: null, sharing: null, repository_bound: false, ...overrides,
  };
}

describe('Rules task prompt', () => {
  it('reports exact block boundaries even with repeated headings and non-BMP characters', () => {
    const same = '2. Task leaf [leaf]\nTask description · rev 17\n\u{1D11E}\n\nRepeated';
    const prompt = assemblePrompt([row('leaf', {description: same}), row('root', {description: same})]);
    const text = prompt!.text!;
    const last = prompt!.sources[1].length!;
    const start = text.length - last;
    expect(text.slice(start)).toBe('2. Task leaf [leaf]\nTask description · rev 17\n' + same);
    expect(text.slice(start-2)).toBe('\n\n' + text.slice(start));
    expect(text.slice(start-2-prompt!.sources[0].length!,start-2))
      .toBe('1. Task root [root]\nTask description · rev 17\n' + same);
  });

  it('renders full ordered owner briefs without fallback descriptions, truncation or evaluation', () => {
    const root = row('root', { publication: 3, goal: 'Ship a cart', constraints: 'No real payments',
      acceptance: 'A receipt appears', description: 'Replaced text' });
    const summary = row('child', { generated: true, description: '<em>Literal reference</em>\n' + 'x'.repeat(8_000) });
    const leaf = row('leaf', { description: 'Use the sample order.' });
    const prompt = assemblePrompt([leaf, summary, root]);
    expect(prompt?.scope).toBe('account');
    expect(prompt?.sources.map(s => [s.id, s.kind, s.revision])).toEqual([
      ['root', 'published', '3'], ['child', 'generated', '17'], ['leaf', 'description', '17'],
    ]);
    const text = prompt!.text!;
    expect(text).not.toContain('Replaced text');
    const lines = [root.goal!, root.constraints!, root.acceptance!, 'Generated summary · reference only',
      summary.description!, leaf.description!];
    const offsets = lines.map(line => text.indexOf(line));
    expect(offsets.every(i => i >= 0)).toBe(true);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(assemblePrompt([leaf, summary, root])).toEqual(prompt);
  });

  it('honors only the nearest explicit policy, with no parent leakage or made-up goal', () => {
    const upper = row('outside', { policy_revision: 50, sharing: false });
    const boundary = row('boundary', { policy_revision: 4, sharing: true, repository_bound: true });
    const leaf = row('leaf', { description: null });
    const prompt = assemblePrompt([leaf, boundary, upper]);
    expect(prompt).toMatchObject({ scope: 'restricted', policy: { revision: 4, repositoryBound: true } });
    expect(prompt?.sources.at(-1)?.kind).toBe('title');
    expect(JSON.stringify(prompt)).not.toContain('outside');
    expect(assemblePrompt([leaf, { ...boundary, sharing: false }, upper])).toEqual({
      taskId: leaf.id, scope: 'disabled', sources: [], text: null,
    });
  });

  it('withholds the entire prompt on an inaccessible, ambiguous or excessive chain', () => {
    expect(assemblePrompt([])).toBeNull();
    expect(assemblePrompt([row('one'), row('one')])).toMatchObject({ scope: 'invalid', text: null, sources: [] });
    expect(assemblePrompt([row('one', { publication: 1 })])?.text).toBeNull();
    const chain = Array.from({ length: 33 }, (_, i) => row(String(i)));
    expect(assemblePrompt(chain)?.scope).toBe('invalid');
    expect(assemblePrompt(chain.slice(0, 32))?.sources.length).toBe(32);
  });
});
