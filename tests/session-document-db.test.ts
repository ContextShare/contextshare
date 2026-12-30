import { beforeAll, expect, it } from 'vitest';
import { maxBatchBytes } from '../src/lib/chatgpt-contract';
import { MAX_CONTENT_CHARS } from '../src/lib/agent-protocol';
import { expectJson, expectStatus, browserFor, request, loginPair, type Browser } from './route-request';
import { postgresSuite, type TestSql } from './isolated-postgres';

postgresSuite('session_document', 'session JSON file transfer (disposable database)', fixture => {
  let raw: TestSql;
  let routes: typeof import('../src/app/api/v1/sessions/[id]/document/route');
  let alice: Browser, bob: Browser;
  const source = { sid: 'source', title: 'Portable session', summary: 'Context Summary Compact', messages: [
    { ordinal: 1, role: 'user', content: 'same' },
    { ordinal: 2, role: 'user', content: 'same' },
    { ordinal: 4, role: 'assistant', content: '  preserved\n' },
  ] };

  async function call(method: 'GET' | 'POST', id: string, body?: unknown,
    options: { browser?: Browser | null; csrf?: boolean; bearer?: string; rawBody?: string } = {}) {
    const browser = options.browser === undefined ? alice : options.browser;
    const req = request(`/api/v1/sessions/${id}/document`, {
      method, browser: browser ?? undefined, csrf: options.csrf, bearer: options.bearer,
      headers: {'content-type': 'application/json'}, ...(method === 'POST' ? {body, rawBody: options.rawBody} : {}),
    });
    const response = await routes[method](req, { params: { id } });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }

  beforeAll(async () => {
    await fixture.create({PCP_BREAK_GLASS_ADMIN_LOGIN: undefined});
    fixture.deploy('document-test-admin-token-32-characters');
    raw = fixture.connect(2);
    await raw`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
      ('alice', 'https://idp.test', 'alice', 'Alice', false), ('bob', 'https://idp.test', 'bob', 'Bob', false)`;
    [alice, bob] = await loginPair(browserFor, 'alice', 'bob');
    for (const id of ['source', 'target', 'concurrent', 'locked', 'archived', 'large', 'long', 'copy', 'edit']) {
      await raw`INSERT INTO sessions (id, title, owner_user_id, class, mode, archived) VALUES
        (${id}, ${id === 'source' ? source.title : 'Existing title'}, 'alice', 'trusted', ${id === 'locked' ? 'locked' : 'wild'}, ${id === 'archived'})`;
    }
    await raw`UPDATE sessions SET context_title = 'Context', context_summary = 'Summary' WHERE id = 'source'`;
    await raw`INSERT INTO compactions (id, session_id, summary) VALUES ('compact', 'source', 'Compact')`;
    for (const message of source.messages) await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at)
      VALUES (${`source-${message.ordinal}`}, 'source', ${message.ordinal}, ${message.role}, ${message.content}, now())`;
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at)
      SELECT 'large-' || n, 'large', n, 'user', 'message ' || n, now() FROM generate_series(1, 601) n`;
    routes = await import('../src/app/api/v1/sessions/[id]/document/route');
  });

  it('exports the full server content as a plain JSON download, including all pages', async () => {
    const exported = await call('GET', 'source');
    expect(exported.status).toBe(200); expect(exported.body).toEqual(source);
    expect(exported.headers.get('content-disposition')).toContain('attachment; filename="pcp-session-source.json"');
    expect(exported.headers.get('cache-control')).toBe('private, no-store');
    expect((await call('GET', 'large')).body.messages).toHaveLength(601);
  });

  it('downloads and restores a long assistant turn intact without duplicating it on replay', async () => {
    const content = '  ' + '文'.repeat(103_562) + '\n';
    await raw`INSERT INTO messages (id, session_id, ordinal, role, provider, content, observed_at)
      VALUES ('long-turn', 'long', 1, 'assistant', 'chatgpt', ${content}, now())`;
    const file = (await expectStatus(call('GET', 'long'), 200)).body;
    expect(file.messages).toEqual([{ ordinal: 1, role: 'assistant', content }]);
    expect((await call('POST', 'copy', file)).body).toMatchObject({ imported: 1, skipped: 0 });
    expect((await call('POST', 'copy', file)).body).toMatchObject({ imported: 0, skipped: 1 });
    expect((await call('GET', 'copy')).body.messages).toEqual(file.messages);
    const tooLarge = '界'.repeat(Math.ceil(maxBatchBytes / 3));
    await expectStatus(call('POST', 'copy', { ...file, messages: [{ ...file.messages[0], content: tooLarge }] }), 422);
    expect((await call('GET', 'copy')).body.messages).toEqual(file.messages);
  });

  it('allows human corrections to long turns until shortened and audits only successful edits', async () => {
    const { PATCH } = await import('../src/app/api/v1/sessions/[id]/messages/[messageId]/route');
    const params = { id: 'edit', messageId: 'edited-turn' };
    const correct = (content: string, browser = alice, csrf = true) => PATCH(
      request('/api/v1/sessions/edit/messages/edited-turn', { method: 'PATCH', browser, csrf, body: { content } }),
      { params },
    );
    // JavaScript measures the ordinary limit in UTF-16 code units.
    const original = '😀'.repeat(MAX_CONTENT_CHARS / 2 + 1);
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at)
      VALUES ('edited-turn', 'edit', 1, 'assistant', ${original}, now())`;
    await expectStatus(correct(original, bob), 403);
    await expectStatus(correct(original, alice, false), 403);
    await expectStatus(correct(''), 400);
    await expectStatus(correct('界'.repeat(Math.ceil(maxBatchBytes / 3))), 400);
    expect((await call('GET', 'edit')).body.messages[0].content).toBe(original);
    const corrected = 'a'.repeat(maxBatchBytes);
    expect((await expectJson(correct(corrected))).content).toBe(corrected);
    expect((await call('GET', 'edit')).body.messages[0].content).toBe(corrected);
    const shorter = 'a'.repeat(MAX_CONTENT_CHARS);
    await expectStatus(correct(shorter), 200);
    expect(await expectJson(correct(shorter + 'x'), 400)).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await call('GET', 'edit')).body.messages[0].content).toBe(shorter);
    const edits = await raw`SELECT id FROM events WHERE session_id = 'edit' AND action = 'message.edited'`;
    expect(edits).toHaveLength(2);
  });

  it('imports into the selected destination, preserves repeated turns, and replays without duplication', async () => {
    const imported = await expectStatus(call('POST', 'target', { _source: { ...source, ready: true, fingerprint: 'ignored', passages: [] } }), 200);
    expect(imported.body).toMatchObject({ imported: 3, skipped: 0, metadata_initialized: true });
    const roundTrip = await call('GET', 'target');
    expect(roundTrip.body).toEqual({ ...source, title: `${source.title} 2`, sid: 'target', messages: source.messages.map((m, i) => ({ ...m, ordinal: i + 1 })) });
    expect((await call('POST', 'target', source)).body).toMatchObject({ imported: 0, skipped: 3, metadata_initialized: false });
    expect((await call('POST', 'source', source)).body).toMatchObject({ imported: 0, skipped: 3 });
    const aliases = await raw`SELECT k.message_id FROM message_sync_keys k
      JOIN messages m ON m.external_message_id=k.external_id
      WHERE k.session_id='source' AND m.session_id='target' ORDER BY m.ordinal`;
    expect(aliases.map(row => row.message_id)).toEqual(['source-1','source-2','source-4']);
    expect((await call('GET', 'source')).body).toEqual(source);
  });

  it('serializes concurrent uploads and audits the document import', async () => {
    const results = await Promise.all([call('POST', 'concurrent', source), call('POST', 'concurrent', source)]);
    expect(results.map(r => r.body.imported).sort()).toEqual([0, 3]);
    const rows = await raw`SELECT details_json FROM events WHERE session_id = 'concurrent' AND action = 'session.document_imported'`;
    expect(rows).toHaveLength(2);
  });

  it('merges a large document without the old paste limit or overwriting existing context', async () => {
    const file = (await call('GET', 'large')).body;
    const imported = await call('POST', 'target', file);
    expect(imported.body).toMatchObject({ imported: 601, metadata_initialized: false });
    const result = (await call('GET', 'target')).body;
    expect(result.messages).toHaveLength(604);
    expect(result.title).toBe(`${source.title} 2`); expect(result.summary).toBe(source.summary);
  });

  it('requires browser ownership and CSRF, and never accepts agent credentials', async () => {
    await expectStatus(call('GET', 'source', undefined, { browser: null }), 401);
    await expectStatus(call('GET', 'source', undefined, { browser: bob }), 403);
    await expectStatus(call('POST', 'target', source, { browser: bob }), 403);
    await expectStatus(call('POST', 'target', source, { csrf: false }), 403);
    await expectStatus(call('GET', 'source', undefined, { browser: null, bearer: 'fake-agent-token' }), 401);
    await expectStatus(call('GET', 'missing'), 404);
  });

  it('rejects invalid, oversized and read-only imports without partial writes', async () => {
    await expectStatus(call('POST', 'target', undefined, { rawBody: '{' }), 400);
    await expectStatus(call('POST', 'target', { ...source, messages: [...source.messages, source.messages[0]] }), 422);
    await expectStatus(call('POST', 'target', undefined, { rawBody: 'x'.repeat(20 * 1024 * 1024 + 1) }), 413);
    for (const id of ['locked', 'archived']) {
      await expectStatus(call('POST', id, source), 409);
      expect((await call('GET', id)).body.messages).toEqual([]);
    }
    expect((await call('GET', 'target')).body.messages).toHaveLength(604);
  });
});
