import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as append } from '../src/app/api/v1/agent/sessions/[id]/messages/route';
import { POST as compact } from '../src/app/api/v1/agent/sessions/[id]/compact/route';
import { POST as ingest } from '../src/app/api/v1/agent/sessions/[id]/ingest/route';
import { POST as dryRun } from '../src/app/api/v1/agent/sessions/[id]/ingest-dry-run/route';
import { DELETE, PATCH } from '../src/app/api/v1/tasks/[id]/route';
import { POST as link } from '../src/app/api/v1/tasks/[id]/sessions/route';
import { TaskDescriptionConflict, TaskError } from '../src/lib/task-store';
import { SESSION_COOKIE, CSRF_HEADER, sha256Hex } from '../src/lib/web-session';

const stub = vi.hoisted(() => ({
  verify: vi.fn(), append: vi.fn(), compact: vi.fn(), lookup: vi.fn(), write: vi.fn(),
  references: vi.fn(), session: vi.fn(), update: vi.fn(), remove: vi.fn(), link: vi.fn(),
}));
vi.mock('../src/lib/db', () => ({ db: {} }));
vi.mock('../src/lib/middleware', () => ({ verifySessionToken: stub.verify }));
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
    const invalid = await compact(post({}), context);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: 'VALIDATION_ERROR', next_steps: [expect.stringContaining('summary')], details: expect.any(Array) });
    expect(stub.compact).not.toHaveBeenCalled();
    stub.append.mockResolvedValue({ ok: false, code: 'SESSION_LOCKED' });
    const messages = [{ role: 'user', content: 'fixture' }];
    const result = await append(post({ messages }), context);
    expect(stub.append).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'one', actor: 'ai:key', canRenameSession: false, messages }));
    expect(result.status).toBe(403);
    expect(await result.json()).toMatchObject({ code: 'SESSION_LOCKED', retryable: false });
  });
});

describe('task write routes', () => {
  const request = (body: unknown, method = 'PATCH', csrf = 'valid') => new NextRequest(
    'https://example.org/api/v1/tasks/one' + (method === 'POST' ? '/sessions' : ''), {
      method, headers: { cookie: `${SESSION_COOKIE}=fixture`, [CSRF_HEADER]: csrf }, body: JSON.stringify(body),
    });
  const login = (method = 'oidc') => stub.lookup.mockResolvedValue({
    found: true, method, csrfHash: sha256Hex('valid'), user: { userId: 'member', isAdmin: false },
  });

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
    expect((await PATCH(denied, context)).status).toBe(404);
    expect(denied.bodyUsed).toBe(false);
    expect(stub.update).not.toHaveBeenCalled();
  });

  it('requires separate access to the linked session', async () => {
    login();
    stub.session.mockResolvedValue({ error: 'Denied', code: 'FORBIDDEN', status: 403 });
    const response = await link(request({ session_id: 'two' }, 'POST'), context);
    expect(response.status).toBe(403);
    expect(stub.write).toHaveBeenCalledWith(expect.objectContaining({ userId: 'member' }), 'one', expect.any(String));
    expect(stub.session).toHaveBeenCalledWith(expect.objectContaining({ userId: 'member' }), 'two', expect.any(String));
    expect(stub.link).not.toHaveBeenCalled();
  });

  it('does not expose the exception or the internal log detail in a public failure', async () => {
    login();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      stub.update.mockRejectedValue(new Error('private detail'));
      const failed = await PATCH(request({ title: 'new' }), context);
      expect(failed.status).toBe(500);
      expect(await failed.json()).toEqual({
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
    const conflict = await PATCH(request({ description: 'older' }), context);
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get('cache-control')).toBe('private, no-store');
    expect(await conflict.json()).toMatchObject({ code: 'TASK_DESCRIPTION_CONFLICT', current_description: 'newer' });
    stub.remove.mockRejectedValue(new TaskError('has children', 409));
    const blocked = await DELETE(request({}, 'DELETE'), context);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: 'TASK_NOT_EMPTY' });
  });
});
