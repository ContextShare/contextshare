import { describe, expect, it } from 'vitest';
import { dryRunIngest, parseIngestPayload } from '../src/lib/ingest';
import { assistant, exchange, user } from './transcript';

const question = '### @user\n\nq';
const conversation = exchange('q', 'a');
const compact = '<PCP_COMPACT>{"summary":"did stuff","decisions":["a"]}</PCP_COMPACT>';
const importOptions = { maxMessages: 500 };

describe('forgiving ingest', () => {
  for (const [name, input, messages] of [
    ['accepts a { messages } object', JSON.stringify({ messages: [user('hi')] }), [user('hi')]],
    ['accepts a ChatML-like array and maps roles',
      JSON.stringify([{ role: 'human', content: 'q' }, { role: 'ai', content: 'a' }]), conversation],
    ['accepts a <PCP_APPEND> block',
      '<PCP_APPEND>{"messages":[{"role":"assistant","content":"ok"}]}</PCP_APPEND>', [assistant('ok')]],
    ['falls back to parsing a raw transcript', 'User: hello\nAssistant: hi there', exchange('hello', 'hi there')],
    ['keeps loose preambles, skips empty turns and leaves heading escapes intact',
      'intro\r\n User: \r\n Bot: answer\r\n\\### @user', exchange('intro', 'answer\n\\### @user')],
    ['trims only turn boundaries and preserves internal spaces, tabs and blank lines',
      'User:   first  \r\n\r\n\tsecond\t\r\nAI:  third', exchange('first  \n\n\tsecond', 'third')],
    ['falls back to loose markers when the only heading is empty',
      'Human: q\nAI: a\n### @tool', exchange('q', 'a\n### @tool')],
    ['prefers populated headings and removes exactly one heading escape',
      'User: ignored\r\n### @ai\r\n### @human\r\nBot: literal\r\n\\### @ai\r\n\\\\### @user\r\n### @function\r\n ok ',
      [user('Bot: literal\n### @ai\n\\### @user'), { role: 'tool', content: 'ok' }]],
    ['captures unstructured text as a single message', 'just a freeform note', [user('just a freeform note')]],
    ['accepts a <PCP_TRANSCRIPT> block with attributes',
      '<PCP_TRANSCRIPT v=1 mode=wild>\n' + question + '\n\n### @assistant\n\na\n</PCP_TRANSCRIPT>', conversation],
    ['recovers an unclosed <PCP_TRANSCRIPT> block', '<PCP_TRANSCRIPT v=1>\n' + question, [user('q')]],
    ['ignores prose before the first heading (agent preambles)',
      'Here is the transcript you asked for:\n\n' + question, [user('q')]],
  ] as const) {
    it(name, () => {
      expect(parseIngestPayload(input)).toEqual({ kind: 'messages', messages });
    });
  }

  it('accepts a <PCP_COMPACT> block', () => {
    const details = { decisions: ['a'], timeline: null, requirements: { active: true }, open_questions: [], artifacts: 0, warnings: false };
    const body = JSON.stringify({ summary: ' did stuff ', ...details, model: 'sample', provider: null, metadata: { ignored: true } });
    expect(parseIngestPayload('<PCP_COMPACT>' + body + '</PCP_COMPACT>')).toStrictEqual({
      kind: 'compact', compact: { summary: 'did stuff', ...details, base_model: 'sample' },
    });
  });

  it('returns an error only for an empty body', () => {
    expect(parseIngestPayload('   ').kind).toBe('error');
  });
});

describe('suggested session title', () => {
  const json = (fields: Record<string, string>) => JSON.stringify({ messages: [user('q')], ...fields });

  for (const [name, input, title] of [
    ['reads title="..." from the PCP_TRANSCRIPT tag',
      '<PCP_TRANSCRIPT v=1 mode=wild title="Rotating the deploy key">\n' + question + '\n</PCP_TRANSCRIPT>',
      'Rotating the deploy key'],
    ["reads title='...' with single quotes",
      "<PCP_TRANSCRIPT title='Fix pool exhaustion'>\n" + question + '\n</PCP_TRANSCRIPT>', 'Fix pool exhaustion'],
    ['carries title through an unclosed transcript tag', '<PCP_TRANSCRIPT title="Deploy notes">\n' + question, 'Deploy notes'],
    ['has no title when the attribute is absent', question, undefined],
    ['reads suggested_session_title from JSON', json({ suggested_session_title: 'JSON title' }), 'JSON title'],
    ['reads session_title from JSON', json({ session_title: 'Alias title' }), 'Alias title'],
    ['ignores the schema placeholder title', json({ suggested_session_title: 'optional title' }), undefined],
  ] as const) {
    it(name, () => {
      const result = parseIngestPayload(input);
      expect(result.kind).toBe('messages');
      if (result.kind === 'messages') expect(result.suggestedTitle).toBe(title);
    });
  }
});

describe('import dedup', () => {
  it('parses a compact-only PCP_COMPACT block', () => {
    expect(parseIngestPayload(compact)).toMatchObject({ kind: 'compact', compact: { summary: 'did stuff' } });
  });

  it('parses a PCP_INGEST block with messages AND a compaction (mixed)', () => {
    const compaction = { summary: 'session summary', open_questions: ['next?'] };
    const block = '<PCP_INGEST>' + JSON.stringify({ messages: conversation, compaction }) + '</PCP_INGEST>';
    const result = parseIngestPayload(block);
    expect(result).toMatchObject({ kind: 'mixed', compact: { summary: 'session summary' } });
    if (result.kind === 'mixed') expect(result.messages).toHaveLength(2);
  });

  it('treats a JSON object with messages and a nested compaction as mixed', () => {
    const input = JSON.stringify({ messages: [user('hi')], compaction: { summary: 's' } });
    expect(parseIngestPayload(input).kind).toBe('mixed');
  });

  it('does not misread a plain { messages } with a stray summary as mixed', () => {
    const input = JSON.stringify({ messages: [user('hi')], summary: 'not a compaction' });
    expect(parseIngestPayload(input).kind).toBe('messages');
  });

  it('parses an agent wrapper object (extra fields + messages array)', () => {
    const messages = exchange('odometer question', 'enter the current reading');
    const input = JSON.stringify({
      protocol: 'personal-context-protocol', upload_status: 'not_uploaded_by_assistant', session_id: 'ses_x', messages,
    });
    const result = parseIngestPayload(input, importOptions);
    expect(result.kind).toBe('messages');
    if (result.kind === 'messages') {
      expect(result.messages.map(m => m.content)).toEqual(['odometer question', 'enter the current reading']);
    }
  });
});

describe('backward-compatible extraction', () => {
  it('distinguishes an empty closed transcript from an unfinished opener', () => {
    const text = compact + '<PCP_TRANSCRIPT title="unfinished">';
    expect(parseIngestPayload(text)).toMatchObject({ kind: 'compact', compact: { summary: 'did stuff' } });
    expect(parseIngestPayload(text + ' </PCP_TRANSCRIPT>')).toEqual({
      kind: 'error', reason: 'PCP_TRANSCRIPT block contained no messages',
    });
  });

  it('honors closed ingest, compact, unfinished literal ingest and legacy append in that order', () => {
    const payload = '{"summary":"partial"}<PCP_APPEND>AI: first\nHuman: second</PCP_APPEND>';
    const partial = '<PCP_INGEST>' + payload;
    expect(parseIngestPayload(compact + '<PCP_INGEST v=1>{}</PCP_INGEST>')).toEqual({
      kind: 'error', reason: 'PCP_INGEST block contained no messages or compaction',
    });
    expect(parseIngestPayload(partial + compact)).toMatchObject({ compact: { summary: 'did stuff' } });
    expect(parseIngestPayload(partial)).toMatchObject({ compact: { summary: 'partial' } });
    expect(parseIngestPayload('<PCP_INGEST v=1>' + payload, { maxMessages: 1 }))
      .toEqual({ kind: 'messages', messages: [assistant('first')] });
  });

  it('uses literal compact text for null while preserving a parsed false value', () => {
    expect(parseIngestPayload('<PCP_COMPACT>null</PCP_COMPACT>')).toEqual({ kind: 'compact', compact: { summary: 'null' } });
    expect(parseIngestPayload('<PCP_COMPACT>false</PCP_COMPACT>').kind).toBe('error');
  });

  it('reads the first embedded array without rewriting quoted brackets or commas', () => {
    const messages = [user('literal ,] and "}" with a backslash \\')];
    const text = 'before ' + JSON.stringify(messages) + ' after {"summary":"ignore"}';
    expect(parseIngestPayload(text)).toEqual({ kind: 'messages', messages });
    expect(parseIngestPayload('"[1,2]"')).toMatchObject({ kind: 'compact', compact: { summary: '[1,2]' } });
  });

  it('finds JSON buried after prose (agent pasted entire response)', () => {
    const text = 'Here is the fallback block you can paste:\n\n' + JSON.stringify({ messages: conversation })
      + '\n\nCopy this into the Import panel.';
    const result = parseIngestPayload(text, importOptions);
    expect(result.kind).toBe('messages');
    if (result.kind === 'messages') expect(result.messages).toHaveLength(2);
  });

  for (const [name, input, options, kind] of [
    ['finds a compact block buried in prose',
      'I could not upload. Here is the fallback:\n\n<PCP_COMPACT>{"summary":"done","decisions":["a","b"]}</PCP_COMPACT>',
      undefined, 'compact'],
    ['handles unclosed PCP_INGEST tag',
      '<PCP_INGEST>{"messages":[{"role":"user","content":"x"}],"compaction":{"summary":"s"}}', undefined, 'mixed'],
    ['handles trailing commas in JSON (lenient parsing)',
      '{"messages":[{"role":"user","content":"hi"},]}', importOptions, 'messages'],
  ] as const) {
    it(name, () => {
      expect(parseIngestPayload(input, options).kind).toBe(kind);
    });
  }
});

describe('dry-run ingest', () => {
  it('validates a message payload without storing', () => {
    const r = dryRunIngest(JSON.stringify({ messages: exchange('hi', 'yo') }));
    expect(r.valid).toBe(true);
    expect(r.would_import).toEqual({ messages: 2, compactions: 0 });
  });

  it('validates a compact payload', () => {
    const r = dryRunIngest('<PCP_COMPACT>{"summary":"s"}</PCP_COMPACT>');
    expect(r.valid).toBe(true);
    expect(r.would_import?.compactions).toBe(1);
  });

  it('returns an actionable error for a message missing content', () => {
    const payload = JSON.stringify({ messages: [{ role: 'user' }] });
    for (const text of [payload, 'Pasted response ' + payload]) {
      const r = dryRunIngest(text);
      expect(r.valid).toBe(false);
      expect(r.code).toBe('INVALID_INGEST_SCHEMA');
      expect(r.message).toMatch(/messages\[0\]\.content/);
      expect(r.next_steps && r.next_steps.length).toBeGreaterThan(0);
    }
  });

  it('rejects empty/garbage with a structured error', () => {
    const r = dryRunIngest('   ');
    expect(r.valid).toBe(false);
    expect(r.code).toBe('INVALID_INGEST_SCHEMA');
  });
});
