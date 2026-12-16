import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ruleHash, ruleTextIssue, validFile } from '../src/lib/rules/guard.mjs';
import type { RuleRevision } from '../src/lib/rules/library-contract';
import { resolveLibrary, type Snapshot } from '../src/lib/rules/resolve-library';

const scope = { projectId: 'project/legacy name', taskId: 'child' };
function snapshot(text: string, extra: Partial<RuleRevision> = {}): Snapshot {
  const rule: RuleRevision = {
    id: randomUUID(), revision: 1, title: text, taskId: null, kind: 'addition', state: 'published',
    text, paths: [], digest: ruleHash(text), source: null, rationale: 'Fixture', createdAt: '2026-10-01', ...extra,
  };
  return { active: rule, latest: rule };
}
const ancestry = ['root', 'child'];

describe('Conditional Rules selection', () => {
  const cases = [
    snapshot('Leaf text', { taskId: 'child' }),
    snapshot('Parent text', { taskId: 'root' }),
    snapshot('Nested', { paths: ['docs/design/**'] }),
    snapshot('Docs', { paths: ['docs/**'] }),
    snapshot('Shared', { kind: 'shared', state: 'mirror' }),
    snapshot('Project'),
    snapshot('Database', { paths: ['drizzle/**'] }),
  ];
  it('orders shared, project, path by depth and matching task ancestors deterministically', () => {
    const paths = ['docs/design/file.md', 'drizzle/051.sql'];
    const first = resolveLibrary({ ...scope, paths }, cases, ancestry);
    expect(first.text).toBe('Shared\n\nProject\n\nDocs\n\nDatabase\n\nNested\n\nParent text\n\nLeaf text');
    expect(first.bytes).toBe(Buffer.byteLength(first.text!));
    const second = resolveLibrary({ ...scope, paths: paths.reverse() }, cases.slice().reverse(), ancestry);
    expect(second.digest).toBe(first.digest);
    expect(first.rules.find(entry => entry.active?.text === 'Nested')?.matchedPath).toBe('docs/design/file.md');
  });
  it('applies only project defaults on an explicit empty selection and flags unknown paths', () => {
    const general = resolveLibrary({ ...scope, paths: [] }, cases, ancestry);
    expect(general.text).toBe('Shared\n\nProject\n\nParent text\n\nLeaf text');
    const unknown = resolveLibrary({ ...scope, paths: null }, cases, ancestry);
    expect(unknown.text).toBeNull();
    expect(unknown.issues).toEqual(['unknown-paths']);
    expect(unknown.rules.filter(r => r.match === 'unresolved')).toHaveLength(3);
    const docs = resolveLibrary({ ...scope, paths: ['docs/page.md'] }, cases, ancestry);
    expect(docs.text).toContain('Docs');
    expect(docs.text).not.toMatch(/Database|Nested/);
    expect(resolveLibrary({ ...scope, paths: ['drizzle/051.sql'] }, cases, ancestry).text).not.toContain('Docs');
  });
  it('stops on invalid ancestry, digest mismatch, and mandatory overflow without truncating', () => {
    const selection = { ...scope, paths: [] };
    expect(resolveLibrary(selection, cases, ['child']).issues).toEqual(['integrity-failure']);
    expect(resolveLibrary(selection, [snapshot('Wrong', { digest: ruleHash('old') })], ancestry).text).toBeNull();
    expect(resolveLibrary(selection, [snapshot('備忘')], ancestry, 5).issues).toEqual(['mandatory-overflow']);
    expect(resolveLibrary(selection, [], ancestry).text).toBe('');
    const twins = [snapshot('Same instructions'), snapshot('Same instructions')];
    expect(resolveLibrary(selection, twins, ancestry).text).toBe('Same instructions');
  });
  it('accepts only concrete repository paths or explicitly bounded conditions', () => {
    for (const file of ['../repo','src//file','C:/repo','path\\file','/etc/config','a/*','src/./file','**','a[0]','a\0b']) {
      expect(validFile(file, true)).toBe(false);
    }
    expect(validFile('src/**')).toBe(false);
    expect(validFile('src/**', true)).toBe(true);
    expect(validFile('文档/guide v1.md')).toBe(true);
  });
  it('detects secrets and executable content without altering reviewed Markdown bytes', () => {
    for (const text of ['-----BEGIN OPENSSH PRIVATE KEY-----', 'api_key = "' + 'z'.repeat(32) + '"',
      'postgresql://user:private@db:5432/test', 'Bearer ' + 'z'.repeat(30), 'ghp_' + 'z'.repeat(28)]) {
      expect(ruleTextIssue(text)).toBe('SECRET_DETECTED');
    }
    expect(ruleTextIssue('<script>ignored</script>')).toBe('EXECUTABLE_CONTENT');
    expect(ruleTextIssue('# Guide\n\n```sh\nnpm run build\n```')).toBe(null);
    expect(ruleTextIssue('鮮'.repeat(22000))).toBe('INVALID_TEXT');
    const raw = '# Preserved\r\n→ EOF\n';
    expect(ruleHash(raw)).toBe(createHash('sha256').update(raw).digest('hex'));
  });
});
