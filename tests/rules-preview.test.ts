import { describe, expect, it } from 'vitest';
import { maxSampleBytes, sampleInput, sampleRules } from '../src/lib/rules/example';
import { previewRules } from '../src/lib/rules/index.mjs';

describe('Conditional Rules sample', () => {
  it('orders shared, project and path instructions and explains each selection', () => {
    const result = previewRules(sampleInput(['docs/checkout.md', 'src/ui/Cart.tsx'], 256));
    expect(result.ready).toBe(true);
    expect(result.matched.map(row => [row.id, row.reason, row.path])).toEqual([
      ['team', 'shared', null], ['checkout', 'project', null],
      ['docs', 'path', 'docs/checkout.md'], ['ui', 'path', 'src/ui/Cart.tsx'],
    ]);
    expect(result.skipped).toEqual([{ id: 'api', revision: 2, reason: 'path-miss' }]);
    expect(result.text).toBe(sampleRules.filter(rule => rule.id !== 'api').map(rule => rule.text).join('\n\n'));
    expect(result.bytes).toBe(Buffer.byteLength(result.text!));
    const replay = previewRules(sampleInput(['src/ui/Cart.tsx', 'docs/checkout.md'], 256));
    expect(replay.digest).toBe(result.digest);
  });

  it('distinguishes unknown paths from an empty or unmatched set', () => {
    const unknown = previewRules(sampleInput(null, maxSampleBytes));
    expect(unknown.ready).toBe(false);
    expect(unknown.text).toBeNull();
    expect(unknown.unresolved.map(row => row.reason)).toEqual(Array(3).fill('unknown-paths'));
    const empty = previewRules(sampleInput([], maxSampleBytes));
    expect(empty.ready).toBe(true);
    expect(empty.matched.map(rule => rule.id)).toEqual(['team', 'checkout']);
    expect(empty.skipped.map(rule => rule.reason)).toEqual(Array(3).fill('path-miss'));
    expect(previewRules(sampleInput(['README.md'], maxSampleBytes)).text).toBe(empty.text);
  });

  it('reserves required instructions including separators and blocks an undersized budget', () => {
    const required = sampleRules.filter(rule => rule.mandatory).map(rule => rule.text).join('\n\n');
    const bytes = Buffer.byteLength(required);
    const exact = previewRules(sampleInput(['src/api/cart.ts'], bytes));
    expect(exact.text).toBe(required);
    expect(exact.bytes).toBe(bytes);
    expect(exact.skipped).toContainEqual({ id: 'checkout', revision: 2, reason: 'budget' });
    const blocked = previewRules(sampleInput(['src/api/cart.ts'], bytes - 1));
    expect(blocked).toMatchObject({ ready: false, text: null, bytes: 0, requiredBytes: bytes });
    expect(blocked.unresolved).toContainEqual({ reason: 'mandatory-overflow', requiredBytes: bytes, maxBytes: bytes - 1 });
  });
});
