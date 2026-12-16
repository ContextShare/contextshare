import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { byteLength, decision, editable, fullPrompt, relativeFiles, sourceKind, type TaskContext } from '../src/components/rules/library-model';
import { FullPrompt } from '../src/components/rules/full-prompt';
import type { RuleResolution, RuleRevision } from '../src/lib/rules/library-contract';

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
    const html = (blocked: boolean) => renderToStaticMarkup(React.createElement(FullPrompt, {text: task.text, task: true, blocked}));
    expect(html(false)).toContain('aria-label="Copy prompt"');
    expect(html(false)).toContain('Leaf &lt;b&gt;literal&lt;/b&gt;');
    expect(html(true)).toContain('Task text without project rules');
    expect(html(true)).not.toContain('Copy prompt');
    expect(html(true)).not.toContain('Full PCP task prompt');
  });
});
