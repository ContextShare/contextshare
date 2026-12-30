import { describe, it, expect } from 'vitest';
import { normalizeExternalKey, MAX_EXTERNAL_KEY_CHARS } from '../src/lib/external-key';

describe('external session keys', () => {
  it.each([undefined, null])('returns null for an absent key (%s)', value => {
    expect(normalizeExternalKey(value)).toBeNull();
  });

  it('accepts a device:kind:id key and trims surrounding space', () => {
    expect(normalizeExternalKey('  win-384de1b4:codex:0199abcd  ')).toBe('win-384de1b4:codex:0199abcd');
  });

  it('is stable, so a retry normalizes to the same identity', () => {
    const first = normalizeExternalKey('win-384de1b4:claude:abc');
    const retry = normalizeExternalKey('win-384de1b4:claude:abc\n');
    expect(retry).toBe(first);
  });

  it('distinguishes the same transcript id on different devices', () => {
    expect(normalizeExternalKey('win-a:codex:1')).not.toBe(normalizeExternalKey('win-b:codex:1'));
  });

  it.each([
    { name: 'an empty key', input: '', error: /must not be empty/ },
    { name: 'a whitespace-only key', input: '   ', error: /must not be empty/ },
    { name: 'a numeric key', input: 42, error: /must be a string/ },
    { name: 'an object key', input: { key: 'x' }, error: /must be a string/ },
    { name: 'an over-long key', input: 'x'.repeat(MAX_EXTERNAL_KEY_CHARS + 1), error: /at most/ },
    { name: 'control characters so keys stay safe to log and echo', input: 'win-a:codex:\u0000', error: /control characters/ },
  ])('rejects $name', ({ input, error }) => {
    expect(() => normalizeExternalKey(input)).toThrow(error);
  });

  it('accepts a key at the length limit', () => {
    expect(normalizeExternalKey('x'.repeat(MAX_EXTERNAL_KEY_CHARS))).toHaveLength(MAX_EXTERNAL_KEY_CHARS);
  });
});
