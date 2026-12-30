import { describe, expect, it } from 'vitest';
import { maxBatchBytes } from '../src/lib/chatgpt-contract';
import { messageInputSchema } from '../src/lib/message-input';
import { parseSessionDocument } from '../src/lib/session-document';

const source = { sid: 'ses_source', title: 'Example', summary: 'Summary', messages: [
  { ordinal: 2, role: 'user', content: 'repeat' },
  { ordinal: 4, role: 'user', content: 'repeat' },
] };

describe('portable OpenSearch session documents', () => {
  it('accepts source documents and hits while dropping derived index fields', () => {
    const indexed = { ...source, fingerprint: 'derived', ready: true, passages: [{ vector: [1, 2] }] };
    expect(parseSessionDocument(indexed)).toMatchObject({ success: true, data: source });
    expect(parseSessionDocument({ _index: 'sessions', _id: source.sid, _source: indexed })).toMatchObject({ success: true, data: source });
  });
  it('accepts every append role and keeps portable messages limited to ordinal, role and content', () => {
    const messages = ['user', 'assistant', 'system', 'tool', 'correction'].map((role, i) => ({ ordinal: i + 1, role, content: '' }));
    const input = { ...source, messages: messages.map(message => ({ ...message, provider: 'ignored' })) };
    expect(parseSessionDocument(input)).toEqual({ success: true, data: { ...source, messages } });
  });
  it('preserves repeated turns, whitespace, empty messages and empty sessions', () => {
    expect(parseSessionDocument(source).success).toBe(true);
    expect(parseSessionDocument({ ...source, messages: [] }).success).toBe(true);
    const input = { ...source, messages: [{ ordinal: 1, role: 'tool', content: '  \n' }] };
    expect(parseSessionDocument(input)).toMatchObject({ success: true, data: input });
  });
  it('bounds portable text in UTF-8 bytes without changing agent append limits', () => {
    const content = '界'.repeat(Math.floor(maxBatchBytes / 3)) + 'x'.repeat(maxBatchBytes % 3);
    const message = { ordinal: 1, role: 'assistant', content };
    const input = { ...source, messages: [message] };
    expect(Buffer.byteLength(content)).toBe(500 * 1024);
    expect(parseSessionDocument(input)).toEqual({ success: true, data: input });
    expect(parseSessionDocument({ ...source, messages: [{ ...message, content: content + 'x' }] }).success).toBe(false);
    expect(messageInputSchema.safeParse(message).success).toBe(false);
  });
  it('rejects duplicate ordinals and malformed documents before any write', () => {
    for (const input of [null, {}, { messages: [] }, { ...source, messages: [{ ordinal: 0, role: 'user', content: 'x' }] },
      { ...source, messages: [source.messages[0], source.messages[0]] },
      { ...source, messages: [{ ordinal: 1, role: 'bogus', content: 'x' }] },
      { ...source, messages: [{ ordinal: 1, role: 'user', content: 'x'.repeat(maxBatchBytes + 1) }] }]) {
      expect(parseSessionDocument(input).success).toBe(false);
    }
  });
});
