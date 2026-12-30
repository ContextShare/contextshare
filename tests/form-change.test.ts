import { afterEach, expect, it, vi } from 'vitest';
import * as forms from '@/components/use-form-change';
import { ImportPanel } from '@/components/dashboard/import-panel';
import { submitChange } from '@/lib/client-request';
import { renderHtml } from './render-html';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const action = {
  consequence: 'Unable to log in', moduleProcess: 'user authentication / admin token check request',
  jsonEndpoint: 'auth check endpoint', rejectionCause: 'token was not accepted',
  failureDetail: 'browser could not reach /api/v1/auth/check or parse its response',
};

it('allows one pending submission and leaves login headers under the caller’s control', async () => {
  let form!: ReturnType<typeof forms.useFormChange>;
  renderHtml(() => { form = forms.useFormChange('/api/v1/auth/check', action); return null; }, {});
  const send = vi.fn(async () => Response.json({ success: true }));
  vi.stubGlobal('fetch', send);
  const headers = { Authorization: 'Bearer candidate' };
  const success = vi.fn();
  const submit = () => form.submit(() => ({ headers }), success);
  await Promise.all([submit(), submit()]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('/api/v1/auth/check', { headers, signal: expect.any(AbortSignal) });
  expect(success).toHaveBeenCalledTimes(1);
  await submit();
  expect(success).toHaveBeenCalledTimes(2);
});

it('does not commit credentials or report errors after the form closes', async () => {
  const controller = new AbortController();
  const apply = vi.fn();
  const rejected = vi.fn();
  const pending = submitChange({ ...action, signal: controller.signal }, async () => Response.json({ success: true }), rejected, apply);
  controller.abort();
  expect(await pending).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  expect(rejected).not.toHaveBeenCalled();
});

it('retains distinct diagnostics for rejected, non-JSON and malformed sign-in responses', async () => {
  const apply = vi.fn();
  const reject = vi.fn();
  for (const [response, detail] of [
    [Response.json({}, {status: 401}), 'token was not accepted'],
    [new Response('bad gateway'), 'auth check endpoint did not return JSON'],
    [new Response('{', { headers: { 'Content-Type': 'application/json' } }), action.failureDetail],
  ] as const) {
    await submitChange(action, async () => response, reject, apply);
    expect(reject).toHaveBeenLastCalledWith(expect.stringContaining(detail));
  }
  expect(apply).not.toHaveBeenCalled();
});

it('keeps import hints and accepts an empty successful import response', async () => {
  const hook = vi.spyOn(forms, 'useFormChange');
  renderHtml(ImportPanel, { sessionId: 'example', onImported: vi.fn() });
  const [url, options] = hook.mock.calls[0];
  expect(url).toBe('/api/v1/sessions/example/import');
  const apply = vi.fn();
  const reject = vi.fn();
  await submitChange(options, async () => Response.json({error: 'Rejected', hint: 'Try plain text'}, {status: 422}), reject, apply);
  expect(reject).toHaveBeenCalledWith('Rejected — Try plain text');
  await submitChange(options, async () => new Response(null, {status: 204}), reject, apply);
  expect(apply).toHaveBeenCalledWith({});
});
