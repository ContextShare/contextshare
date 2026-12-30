import { afterEach, expect, it, vi } from 'vitest';
import * as cdk from '@cdk/visible-read';
import { useUiRead } from '@/components/account-snapshot';
import { CompactionList, useCompactions } from '@/components/dashboard/compaction-list';
import { renderHtml } from './render-html';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shares the verified summary list with the transcript and rejects missing export data', async () => {
  vi.stubGlobal('document', { cookie: '__Host-pcp_csrf=first', hidden: false });
  vi.stubGlobal('localStorage', { getItem: () => null });
  const visible = vi.spyOn(cdk, 'useVisibleRead');
  renderHtml(() => { useCompactions('test/id'); return null; }, {});
  const [scope, load] = visible.mock.calls[0];
  const compactions = [{id: 'one', summary: 'Saved summary', decisions: ['Decision']}];
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({compactions})).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  expect(scope).toBe('test/id');
  expect((await load(signal)).data).toEqual(compactions);
  expect(fetch).toHaveBeenCalledWith('/api/v1/sessions/test%2Fid/compactions', expect.objectContaining({
    signal, cache: 'no-store', redirect: 'error', headers: {'X-PCP-CSRF': 'first'},
  }));
  expect(renderHtml(CompactionList, {compactions})).toContain('Saved summary');
  expect(renderHtml(CompactionList, {})).toBe('');
  await expect(load(signal)).rejects.toThrow();
});

// Exercise the host adapter passed to the CDK. The CDK tests cover listener and render lifetimes.
function delayedRead(token = '') {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('document', { cookie: '__Host-pcp_csrf=first', hidden: false });
  vi.stubGlobal('localStorage', { getItem: () => token });
  const visible = vi.spyOn(cdk, 'useVisibleRead');
  const read = vi.fn(async () => 'matches');
  renderHtml(() => {
    useUiRead('query', read, { delayMs: 200, timeoutMs: 9000 });
    return null;
  }, {});
  const [scope, load, options] = visible.mock.calls[0];
  expect(scope).toBe('query');
  expect(options?.timeoutMs).toBe(9000);
  const request = new AbortController();
  return { read, request, result: load(request.signal) };
}

it.each(['cancel', 'change account', 'hide'])('does not send a pending query after %s', async action => {
  const { read, request, result } = delayedRead();
  const rejected = expect(result).rejects.toThrow();
  if (action === 'cancel') request.abort();
  if (action === 'change account') document.cookie = '__Host-pcp_csrf=second';
  if (action === 'hide') Object.assign(document, {hidden: true});
  await vi.advanceTimersByTimeAsync(200);
  await rejected;
  expect(read).not.toHaveBeenCalled();
});

it.each(['', 'emergency'])('checks the opening account before reading and on later renders (%s)', async token => {
  const { read, request, result } = delayedRead(token);
  await vi.advanceTimersByTimeAsync(199);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const snapshot = await result;
  expect(read).toHaveBeenCalledWith('query', request.signal, {
    'X-PCP-CSRF': 'first', ...(token && {Authorization: 'Bearer ' + token}),
  });
  expect(snapshot.data).toBe('matches');
  expect(snapshot.current()).toBe(true);
  vi.stubGlobal('localStorage', { getItem: () => 'different' });
  expect(snapshot.current()).toBe(false);
});
