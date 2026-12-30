import { describe, it, expect } from 'vitest';
import { dedupeNewMessages, messageKey } from '../src/lib/import-merge';
import { exchange, user } from './transcript';

describe('import dedup', () => {
  it('keys by role and trimmed content', () => {
    expect(messageKey('user', '  hi  ')).toBe(messageKey('user', 'hi'));
    expect(messageKey('user', 'hi')).not.toBe(messageKey('assistant', 'hi'));
  });

  it.each([
    {
      name: 'keeps only messages not already recorded, preserving order',
      existing: exchange('q1', 'a1'), incoming: [...exchange('q1', 'a1'), ...exchange('q2', 'a2')],
      fresh: ['q2', 'a2'], skipped: 2,
    },
    {
      name: 'collapses duplicates within the same paste',
      existing: [], incoming: [user('same'), user('same')], fresh: ['same'], skipped: 1,
    },
    {
      name: 're-pasting an already-recorded conversation imports nothing new',
      existing: exchange('hello', 'hi there'), incoming: exchange('hello', 'hi there'), fresh: [], skipped: 2,
    },
  ])('$name', ({ incoming, existing, fresh, skipped }) => {
    const result = dedupeNewMessages(incoming, existing);
    expect(result.skipped).toBe(skipped);
    expect(result.fresh).toHaveLength(fresh.length);
    expect(result.fresh.map(message => message.content)).toEqual(fresh);
  });
});
