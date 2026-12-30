import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectJson, expectStatus, jsonRequest } from './route-request';
import { POST as append } from '../src/app/api/v1/agent/sessions/[id]/messages/route';
import { POST as legacyAppend } from '../src/app/api/v1/sessions/[id]/messages/route';
import { POST as paste } from '../src/app/api/v1/sessions/[id]/import/route';
import { POST as compact } from '../src/app/api/v1/agent/sessions/[id]/compact/route';
import { POST as ingest } from '../src/app/api/v1/agent/sessions/[id]/ingest/route';
import { POST as dryRun } from '../src/app/api/v1/agent/sessions/[id]/ingest-dry-run/route';
import { PATCH as reviewConflict } from '../src/app/api/v1/conflicts/[id]/route';
import { POST as managerSearch } from '../src/app/api/v1/manager/search/route';
import { POST as managerMint } from '../src/app/api/v1/manager/sessions/[id]/tokens/route';
import { GET as managerTree } from '../src/app/api/v1/manager/tree/route';
import { POST as createCredential } from '../src/app/api/v1/service-credentials/route';
import { DELETE, PATCH } from '../src/app/api/v1/tasks/[id]/route';
import { POST as link } from '../src/app/api/v1/tasks/[id]/sessions/route';
import { TaskDescriptionConflict, TaskError } from '../src/lib/task-store';
import { sha256Hex } from '../src/lib/web-session';

const stub = vi.hoisted(() => ({
  scoped: vi.fn(), conflict: vi.fn(), ordered: vi.fn(),
  verify: vi.fn(), append: vi.fn(), compact: vi.fn(), existing: vi.fn(), lookup: vi.fn(), write: vi.fn(),
  references: vi.fn(), session: vi.fn(), update: vi.fn(), remove: vi.fn(), link: vi.fn(),
}));
vi.mock('../src/lib/db', () => ({ db: { select: () => ({ from: () => ({ where: stub.existing, orderBy: stub.ordered }) }) } }));
vi.mock('../src/lib/middleware', () => ({ verifySessionToken: stub.verify, verifyScopedToken: stub.scoped }));
vi.mock('../src/lib/conflict-access', () => ({ authorizeConflict: stub.conflict }));
vi.mock('../src/lib/recording-store', () => ({ appendMessagesToSession: stub.append, recordCompaction: stub.compact }));
vi.mock('../src/lib/web-session', async () => ({
  ...await vi.importActual<typeof import('../src/lib/web-session')>('../src/lib/web-session'), lookupWebSession: stub.lookup,
}));
vi.mock('../src/lib/board-access', () => ({ authorizeTaskWrite: stub.write, authorizeTaskReferences: stub.references }));
vi.mock('../src/lib/session-access', () => ({ authorizeSession: stub.session }));
vi.mock('../src/lib/task-views', () => ({ taskDetail: vi.fn() }));
vi.mock('../src/lib/task-store', async () => ({
  ...await vi.importActual<typeof import('../src/lib/task-store')>('../src/lib/task-store'),
  updateTask: stub.update, deleteTask: stub.remove, linkTaskSession: stub.link,
}));

const context = { params: { id: 'one' } };
const login = (method = 'oidc') => stub.lookup.mockResolvedValue({
  found: true, method, csrfHash: sha256Hex('valid'), user: { userId: 'member', isAdmin: false },
});
const member = (csrfValue = 'valid') => ({sessionValue: 'fixture', csrfValue});
const post = (body: unknown) => new NextRequest('https://example.org/api/v1/agent/sessions/one/messages', {
  method: 'POST', body: JSON.stringify(body),
});
beforeEach(() => { vi.resetAllMocks(); });

describe('agent recording routes', () => {
  it('checks session scope before consuming a body or calling the store', async () => {
    stub.verify.mockResolvedValue({ error: 'Wrong session', code: 'SESSION_MISMATCH', status: 403 });
    for (const route of [append, compact, ingest, dryRun]) {
      const request = post({});
      const response = await route(request, context);
      expect(stub.verify).toHaveBeenCalledWith(request, 'one');
      expect(request.bodyUsed).toBe(false);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, code: 'SESSION_MISMATCH', message: 'Wrong session' });
    }
    expect(stub.append).not.toHaveBeenCalled();
    expect(stub.compact).not.toHaveBeenCalled();
  });

  it('validates fallback compactions without writing, then records one on ingest', async () => {
    stub.verify.mockResolvedValue({ success: true, tokenId: 'key', canRenameSession: false });
    const body = { summary: 'Fixture summary' };
    const preview = await dryRun(post(body), context);
    expect(await preview.json()).toMatchObject({ valid: true, would_import: { compactions: 1, messages: 0 } });
    expect(stub.compact).not.toHaveBeenCalled();
    stub.compact.mockResolvedValue({ ok: true });
    const result = await ingest(post(body), context);
    expect(await result.json()).toMatchObject({ ok: true, imported: { messages: 0, compactions: 1, events: 1 } });
    expect(stub.compact).toHaveBeenCalledTimes(1);
    expect(stub.compact).toHaveBeenCalledWith({ sessionId: 'one', compact: expect.objectContaining(body), actor: 'ai:key' });
    expect(stub.append).not.toHaveBeenCalled();
  });

  it('preserves validation guidance, actor and rename scope, and locked-session failures', async () => {
    stub.verify.mockResolvedValue({ success: true, tokenId: 'key', canRenameSession: false });
    const invalid = await expectJson(compact(post({}), context), 400);
    expect(invalid).toMatchObject({ code: 'VALIDATION_ERROR', next_steps: [expect.stringContaining('summary')], details: expect.any(Array) });
    expect(stub.compact).not.toHaveBeenCalled();
    stub.append.mockResolvedValue({ ok: false, code: 'SESSION_LOCKED' });
    const messages = [{ role: 'user', content: 'fixture' }];
    const result = await append(post({ messages }), context);
    expect(stub.append).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'one', actor: 'ai:key', canRenameSession: false, messages }));
    expect(result.status).toBe(403);
    expect(await result.json()).toMatchObject({ code: 'SESSION_LOCKED', retryable: false });
    expect(await expectJson(legacyAppend(post({ messages }), context), 403))
      .toMatchObject({ code: 'SESSION_LOCKED', error: expect.stringContaining('locked') });
    stub.append.mockResolvedValue({ ok: false, code: 'SESSION_ARCHIVED' });
    expect((await expectJson(legacyAppend(post({ messages }), context), 403)).code).toBe('FORBIDDEN');
  });

  it.each(['ai:key', 'human:import'])('deduplicates a mixed import without renaming from %s', async actor => {
    const prior = { role:'user', content:'seen' }, fresh = { role:'assistant', content:'reply' };
    const body = { messages:[prior, fresh, fresh], compaction:{ summary:'summary' }, suggested_session_title:'Ignored' };
    stub.verify.mockResolvedValue({ success:true, tokenId:'key', canRenameSession:false });
    login();
    stub.session.mockResolvedValue(null);
    stub.existing.mockResolvedValue([prior]);
    stub.compact.mockResolvedValue({ ok:true });
    stub.append.mockResolvedValue({ ok:true, messages:[{ id:'new', ordinal:2 }], duplicates:0 });
    const result = await expectJson(actor === 'ai:key' ? ingest(post(body), context) :
      paste(jsonRequest('/api/v1/sessions/one/import', 'POST', member(), {payload:JSON.stringify(body)}), context));
    expect(result.imported).toEqual({ messages:1, compactions:1, events:2, duplicates_skipped:2 });
    expect(stub.compact.mock.invocationCallOrder[0]).toBeLessThan(stub.append.mock.invocationCallOrder[0]);
    expect(stub.append.mock.calls[0][0]).toMatchObject({ actor, messages:[fresh], canRenameSession:actor === 'human:import' });
    expect(stub.append.mock.calls[0][0].suggestedTitle).toBeUndefined();
  });

  it('reports the same locked-session denial when pasting a summary', async () => {
    login();
    stub.session.mockResolvedValue(null);
    stub.compact.mockResolvedValue({ ok: false, code: 'SESSION_LOCKED' });
    const req = jsonRequest('/api/v1/sessions/one/import', 'POST', member(), {summary: 'Fixture summary'});
    expect((await expectJson(paste(req, context), 403)).code).toBe('SESSION_LOCKED');
    expect(stub.append).not.toHaveBeenCalled();
  });
});

describe('route authorization before body parsing', () => {
  it('checks admin membership and binds each resource check to its own request', async () => {
    login();
    const admin = jsonRequest('/api/v1/service-credentials', 'POST', member(), {});
    expect((await expectJson(createCredential(admin), 403)).code).toBe('FORBIDDEN');
    expect(admin.bodyUsed).toBe(false);

    stub.conflict.mockImplementation(async (_actor: unknown, id: string) => ({ status: 404, code: 'NOT_FOUND', error: id }));
    await Promise.all(['one', 'two'].map(async id => {
      const request = jsonRequest('/api/v1/conflicts/' + id, 'PATCH', member(), {});
      expect(await expectJson(reviewConflict(request, { params: { id } }), 404)).toEqual({ code: 'NOT_FOUND', error: id });
      expect(stub.conflict).toHaveBeenCalledWith(expect.objectContaining({ userId: 'member' }), id, 'Unable to update sync conflict');
      expect(request.bodyUsed).toBe(false);
    }));
  });

  it('checks manager credentials, then capability, then session scope', async () => {
    const search = jsonRequest('/api/v1/manager/search', 'POST', 'invalid', {});
    stub.scoped.mockResolvedValueOnce({ status: 401, error: 'Expired', code: 'UNAUTHORIZED' });
    expect(await expectJson(managerSearch(search), 401)).toEqual({ error: 'Expired', code: 'UNAUTHORIZED' });
    expect(search.bodyUsed).toBe(false);

    const mint = () => jsonRequest('/api/v1/manager/sessions/one/tokens', 'POST', 'manager', {});
    const denied = mint();
    stub.scoped.mockResolvedValueOnce({ token: { permissions: { read_all: true } } });
    expect((await expectJson(managerMint(denied, context), 403)).error).toContain('token lacks mint_tokens');
    expect(denied.bodyUsed).toBe(false);
    expect(stub.existing).not.toHaveBeenCalled();

    const outside = mint();
    stub.scoped.mockResolvedValueOnce({ token: { permissions: { mint_tokens: true }, scope: 'folder', folderId: 'mine' } });
    stub.existing.mockResolvedValueOnce([{ topicId: 'other' }]);
    expect((await expectJson(managerMint(outside, context), 403)).error).toContain('session outside token scope');
    expect(outside.bodyUsed).toBe(false);
  });
});

it('keeps the manager tree scoped, ordered and free of archived rows and extra fields', async () => {
  const read = () => managerTree(jsonRequest('/api/v1/manager/tree', 'GET', 'manager'));
  stub.scoped.mockResolvedValueOnce({ token: { permissions: {} } });
  expect((await expectJson(read(), 403)).error).toContain('token lacks read_all');
  expect(stub.ordered).not.toHaveBeenCalled();

  const mine = { id: 'mine', title: 'Mine' }, empty = { id: 'empty', title: 'Empty' };
  const other = { id: 'other', title: 'Other' };
  const first = { id: 'z', title: 'Earlier', last_message_at: '2026-01-01T00:00:00Z' };
  const second = { id: 'a', title: 'Later', last_message_at: '2026-01-02T00:00:00Z' };
  const outside = { ...first, id: 'outside' };
  const loose = { id: 'loose', title: 'No folder', last_message_at: null };
  const folder = { ...mine, sessions: [first, second] };
  for (const scope of ['global', 'folder']) {
    const token = { permissions: { read_all: true }, scope, folderId: scope === 'folder' ? mine.id : null };
    stub.scoped.mockResolvedValueOnce({ token });
    stub.ordered.mockResolvedValueOnce([mine, { id: 'old', title: 'Archived', archived: true }, other, empty])
      .mockResolvedValueOnce([
        { ...first, topic_id: mine.id }, { ...outside, topic_id: other.id },
        { ...first, id: 'gone', topic_id: mine.id, archived: true },
        { ...second, topic_id: mine.id }, { ...second, id: 'hidden', topic_id: 'old' },
        { ...loose, topic_id: null }, { ...loose, id: 'deleted', topic_id: null, archived: true },
      ]);
    expect(await expectJson(read())).toEqual(scope === 'folder'
      ? { folders: [folder], uncategorized: [] }
      : { folders: [folder, { ...other, sessions: [outside] }, { ...empty, sessions: [] }], uncategorized: [loose] });
  }
});

describe('task write routes', () => {
  const request = (body: unknown, method = 'PATCH', csrf = 'valid') =>
    jsonRequest('/api/v1/tasks/one' + (method === 'POST' ? '/sessions' : ''), method, member(csrf), body);

  it('keeps CSRF, recovery and task access checks ahead of validation and writes', async () => {
    login('recovery');
    const bad = request({}, 'PATCH', 'wrong');
    expect(await (await PATCH(bad, context)).json()).toMatchObject({ code: 'CSRF_REJECTED' });
    expect(bad.bodyUsed).toBe(false);
    expect(stub.write).not.toHaveBeenCalled();
    expect(await (await PATCH(request({ parent_id: null }), context)).json()).toMatchObject({ code: 'OIDC_SIGN_IN_REQUIRED' });
    expect(stub.references).not.toHaveBeenCalled();
    stub.write.mockResolvedValue({ error: 'Missing', code: 'NOT_FOUND', status: 404 });
    const denied = request({});
    await expectStatus(PATCH(denied, context), 404);
    expect(denied.bodyUsed).toBe(false);
    expect(stub.update).not.toHaveBeenCalled();
  });

  it('requires separate access to the linked session', async () => {
    login();
    stub.session.mockResolvedValue({ error: 'Denied', code: 'FORBIDDEN', status: 403 });
    await expectStatus(link(request({ session_id: 'two' }, 'POST'), context), 403);
    expect(stub.write).toHaveBeenCalledWith(expect.objectContaining({ userId: 'member' }), 'one', expect.any(String));
    expect(stub.session).toHaveBeenCalledWith(expect.objectContaining({ userId: 'member' }), 'two', expect.any(String));
    expect(stub.link).not.toHaveBeenCalled();
  });

  it('does not expose the exception or the internal log detail in a public failure', async () => {
    login();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      stub.update.mockRejectedValue(new Error('private detail'));
      expect(await expectJson(PATCH(request({ title: 'new' }), context), 500)).toEqual({
        code: 'INTERNAL_ERROR', error: 'Unable to update task: task administration / update task - internal error occurred',
      });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('task update failed; Error: private detail'));
    } finally {
      log.mockRestore();
    }
  });

  it('keeps private description conflicts and delete errors distinct', async () => {
    login();
    stub.update.mockRejectedValue(new TaskDescriptionConflict('newer'));
    const conflict = await expectJson(PATCH(request({ description: 'older' }), context), 409, 'private, no-store');
    expect(conflict).toMatchObject({ code: 'TASK_DESCRIPTION_CONFLICT', current_description: 'newer' });
    stub.remove.mockRejectedValue(new TaskError('has children', 409));
    expect(await expectJson(DELETE(request({}, 'DELETE'), context), 409)).toMatchObject({ code: 'TASK_NOT_EMPTY' });
  });
});
