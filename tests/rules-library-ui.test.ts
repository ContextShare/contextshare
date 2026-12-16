import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { byteLength, decision, editable, fullPrompt, relativeFiles, sourceKind, type TaskContext } from '../src/components/rules/library-model';
import { FullPrompt } from '../src/components/rules/full-prompt';
import { ruleSections, taskSections } from '../src/components/rules/prompt-sections';
import type { RuleEntry, RuleProject, RuleResolution, RuleRevision } from '../src/lib/rules/library-contract';
import { assemblePrompt, type PromptRow } from '../src/lib/rules/task-prompts';

const revision: RuleRevision = {
  id: 'item', kind: 'addition', state: 'published', title: 'Review', taskId: null, revision: 2,
  text: 'First line\nSecond line', rationale: 'Synthetic change', digest: 'a'.repeat(64),
  paths: ['src/**'], source: null, createdAt: '2026-06-15T16:00:00Z',
};
const task: TaskContext = {
  taskId: 'leaf', scope: 'account', policy: null, sources: [], text: 'Root\n\nChild\n\nLeaf <b>literal</b>',
};
const resolved: RuleResolution = {
  projectId: 'project', taskId: task.taskId, paths: ['src/view.ts'], text: revision.text,
  digest: revision.digest, rules: [], bytes: byteLength(revision.text), issues: [],
};
const project: RuleProject = {
  id: 'project', name: 'Checkout', repository: 'git:example.test/store/checkout', mirrors: 2,
  published: 3, drafts: 1, boundBy: 'leaf', removable: true,
};

describe('Conditional Rules library controls', () => {
  it('accepts concrete paths in a preview and allows only directory suffixes in rule patterns', () => {
    expect(relativeFiles('', false)).toEqual([]);
    expect(relativeFiles('src/file with spaces.ts\r\n\nsrc/file with spaces.ts\nREADME.md', false))
      .toEqual(['src/file with spaces.ts', 'README.md']);
    expect(relativeFiles('src/**\ndocs/readme.md', true)).toEqual(['src/**', 'docs/readme.md']);
    expect(relativeFiles('src/**', false)).toBeNull();
    expect(relativeFiles('abc/'.repeat(128), true)).toBeNull();
    expect(relativeFiles('a'.repeat(512), false)).toHaveLength(1);
    expect(relativeFiles('a'.repeat(513), false)).toBeNull();
    for (const path of ['../repo', 'src//a', '/tmp/test', 'a/./b', 'a ', 'D:\\tmp', 'x?', 'src/*.ts', '**', 'a[0]', 'a\0b']) {
      expect(relativeFiles(path, true)).toBeNull();
    }
    const lines = (n: number) => Array.from({length: n}, (_, i) => 'file-' + i).join('\n');
    expect(relativeFiles(lines(16), true)).toHaveLength(16);
    expect(relativeFiles(lines(17), true)).toBeNull();
    expect(relativeFiles(lines(256), false)).toHaveLength(256);
    expect(relativeFiles(lines(257), false)).toBeNull();
  });

  it('keeps Git mirrors and project or ancestor additions read-only in a task view', () => {
    expect(editable(revision, null)).toBe(true);
    expect(editable(revision, 'child')).toBe(false);
    expect(editable({...revision, taskId: 'parent'}, 'child')).toBe(false);
    expect(editable({...revision, taskId: 'child'}, 'child')).toBe(true);
    for (const kind of ['git','shared'] as const) {
      expect(editable({...revision,kind}, null)).toBe(false);
      expect(sourceKind({...revision,kind})).toContain('Git mirror');
    }
    expect(byteLength('😀'.repeat(16384))).toBe(65536);
    expect(byteLength('😀'.repeat(16384) + 'x')).toBeGreaterThan(65536);
  });

  it('explains the currently published path even with a different pending draft', () => {
    const draft: RuleRevision = {...revision, state: 'draft', revision: 3, paths: ['docs/**']};
    const reason = decision({latest: draft, active: revision, matchedPath: 'src/view.ts', match: 'path'});
    expect(reason).toContain('src/view.ts');
    expect(reason).toContain('src/**');
    expect(reason).not.toContain('docs/**');
  });

  it('prepends selected instructions only to the corresponding complete task prompt', () => {
    expect(fullPrompt(resolved, task)).toBe(revision.text + '\n\n' + task.text);
    expect(fullPrompt({...resolved, text: ''}, task)).toBe(task.text);
    expect(fullPrompt({...resolved, taskId: null})).toBe(revision.text);
    expect(fullPrompt(resolved)).toBeNull();
    expect(fullPrompt({...resolved, taskId: 'other'}, task)).toBeNull();
    expect(fullPrompt({...resolved, text: null}, task)).toBeNull();
    expect(fullPrompt({...resolved, issues: ['unknown-paths']}, task)).toBeNull();
  });
});

describe('Rules prompt markup', () => {
  beforeAll(() => { vi.stubGlobal('React', React); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('keeps literal Markdown and withholds copy on a blocked prompt', () => {
    const html = (blocked: boolean) => renderToStaticMarkup(React.createElement(FullPrompt, {task, blocked}));
    expect(html(false)).toContain('aria-label="Copy prompt"');
    expect(html(false)).toContain('aria-label="How agents load context"');
    expect(html(false)).not.toContain('Copy Rules only');
    expect(html(false)).toContain('Leaf &lt;b&gt;literal&lt;/b&gt;');
    expect(html(true)).toContain('Task text without project rules');
    expect(html(true)).not.toContain('Copy prompt');
    expect(html(true)).not.toContain('Copy Rules only');
    expect(html(true)).not.toContain('Full PCP task prompt');
  });

  it('uses exact UTF-16 lengths even if Markdown contains matching headings and extra blank lines', () => {
    const row: PromptRow = {
      id: 'leaf', title: 'Child \u{20000}', description: 'literal\n\n2. Child \u{20000} [leaf]\nTask description\n<script>bad()</script>',
      generated: false, revision: null, publication: null, goal: null, constraints: null, acceptance: null,
      policy_revision: null, sharing: null, repository_bound: false,
    };
    const current = assemblePrompt([row, {...row, id: 'root', title: 'Parent', publication: 7, goal: 'Goal \u{20001}\n\n'}]) as TaskContext;
    const parts = taskSections(current);
    expect(parts.map(p => p.kind)).toEqual(['context', 'brief', 'brief']);
    expect(parts.map(p => p.text).join('\n\n')).toBe(current.text);
    expect(parts[1].label).toContain('rev 7');
    expect(parts[2].sources[0]).toContain('Parent → Child \u{20000}');
    expect(parts[2].text).toContain(row.description);
    const html = renderToStaticMarkup(React.createElement(FullPrompt, {task: current}));
    expect(html).toContain('aria-label="Source for 1 · Published brief · rev 7"');
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    for (const length of [0, 7, 1e9, undefined]) {
      const fallback = taskSections({...current, sources: current.sources.map(s => ({...s, length}))});
      expect(fallback.map(p => p.text)).toEqual([current.text]);
    }
  });

  it('groups duplicate matches in server order and labels only active revisions', () => {
    const source = {repository: project.repository, commit: 'a'.repeat(40), path: 'AGENTS.md', parentCommit: 'b'.repeat(40)};
    const git: RuleRevision = {...revision, source, kind: 'git', state: 'mirror', paths: [], text: 'Checkout', digest: 'git'};
    const shared: RuleRevision = {...git, kind: 'shared', source: {...source, repository: 'git:example.test/common/rules'},
      text: 'Common', digest: 'shared'};
    const base = {...revision, paths: [], text: 'Defaults', digest: 'base'};
    const addition = {...revision, taskId: 'leaf', text: 'For task', digest: 'task'};
    const match = (active: RuleRevision, match: RuleEntry['match']): RuleEntry =>
      ({active, latest: active, match, matchedPath: active.paths.length ? 'src/view.ts' : null});
    const entries: RuleEntry[] = [
      match(shared, 'shared'), match(git, 'project'), match(base, 'project'),
      match({...base, id: 'second', title: 'Also active'}, 'project'),
      {...match(revision, 'path'), latest: {...revision, state: 'draft', title: 'Pending', text: 'UNPUBLISHED', revision: 3}},
      match(addition, 'task'), match({...revision, title: 'Ignored', text: 'WRONG PATH'}, 'miss'),
    ];
    const text = [shared, git, base, revision, addition].map(r => r.text).join('\n\n');
    const report = {...resolved, rules: entries, text};
    const renamed = {...project, sourceRepository: 'git:example.test/current/checkout'};
    const parts = ruleSections(report, renamed, task);
    expect(parts.map(p => p.kind)).toEqual(['shared', 'git', 'project', 'path', 'addition']);
    expect(parts.map(p => p.text).join('\n\n')).toBe(report.text);
    expect(parts.filter(p => p.addedByPath).map(p => p.text)).toEqual([revision.text, addition.text]);
    expect(parts[2].sources).toHaveLength(2);
    expect(parts[0].sources[0]).toEqual(expect.arrayContaining([
      'Source · git:example.test/common/rules', 'File · AGENTS.md', 'Commit · ' + source.commit,
      'Parent commit · ' + source.parentCommit, 'Current repository · ' + renamed.sourceRepository,
    ]));
    expect(parts[3].sources[0]).toContain('Matched file · src/view.ts');
    expect(JSON.stringify(parts)).not.toMatch(/UNPUBLISHED|Pending|WRONG PATH|Ignored/);
    expect(ruleSections({...report, text: 'Unexpected format'}, project, task).map(p => p.text)).toEqual(['Unexpected format']);
  });

  it('compares matched paths with no changed files, accounting for duplicate unconditional text', () => {
    const conditional: RuleEntry = {active: revision, latest: revision, matchedPath: 'src/view.ts', match: 'path'};
    const always = {...revision, id: 'always', taskId: task.taskId, paths: []};
    const unconditional: RuleEntry = {active: always, latest: always, matchedPath: null, match: 'task'};
    for (const rules of [[conditional, unconditional], [unconditional, conditional]]) {
      const report = {...resolved, rules};
      const parts = ruleSections(report, project, task);
      expect(parts).toHaveLength(1);
      expect(parts[0].sources).toHaveLength(2);
      expect(parts[0].addedByPath).toBe(false);
      const show = (report: RuleResolution) => renderToStaticMarkup(React.createElement(FullPrompt, {task, project, report}));
      expect(show(report)).toContain('aria-label="Path diff"');
      expect(show({...report, paths: []})).not.toContain('aria-label="Path diff"');
      expect(show({...report, text: 'Different format'})).not.toContain('aria-label="Path diff"');
    }
  });

  it('never renders a combined prompt or source tooltip with unresolved or mismatched scope', () => {
    for (const report of [{...resolved, projectId: 'elsewhere'}, {...resolved, taskId: null},
      {...resolved, text: null}, {...resolved, issues: ['unknown-paths']}]) {
      expect(ruleSections(report, project, task)).toEqual([]);
      expect(renderToStaticMarkup(React.createElement(FullPrompt, {task, project, report}))).toBe('');
    }
  });
});
