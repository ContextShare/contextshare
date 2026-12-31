import { afterEach, expect, it, vi } from 'vitest';
import { fetchSignedInUser, signOut, watchSignedInUser } from '@/lib/client-auth';

afterEach(() => { vi.unstubAllGlobals(); });

function browser() {
  const replies: ((response: Response) => void)[] = [];
  const send = vi.fn(() => new Promise<Response>(resolve => replies.push(resolve)));
  const token = { value: '' };
  vi.stubGlobal('fetch', send);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { cookie: '__Host-pcp_csrf=first', hidden: false }));
  vi.stubGlobal('localStorage', { getItem: () => token.value, removeItem: () => { token.value = ''; } });
  return { send, replies, token };
}

it('shares only unsettled identity reads, including a failed check', async () => {
  const { send, replies } = browser();
  const reads = [fetchSignedInUser(), fetchSignedInUser()];
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('/api/v1/auth/me', { headers: { 'X-PCP-CSRF': 'first' }, cache: 'no-store' });
  const account = { user_id: 'first' };
  replies[0](Response.json(account));
  expect(await Promise.all(reads)).toEqual([account, account]);
  const denied = [fetchSignedInUser(), fetchSignedInUser()];
  replies[1](new Response(null, { status: 401 }));
  expect(await Promise.all(denied)).toEqual([null, null]);
  const retry = fetchSignedInUser();
  replies[2](Response.json(account));
  expect(await retry).toEqual(account);
  expect(send).toHaveBeenCalledTimes(3);
});

it.each(['cookie', 'token'])('discards a superseded %s response without disturbing the replacement', async method => {
  const { send, replies, token } = browser();
  const old = fetchSignedInUser();
  if (method === 'cookie') document.cookie = '__Host-pcp_csrf=second';
  else token.value = 'admin';
  const next = fetchSignedInUser();
  replies[0](Response.json({ user_id: 'old' }));
  expect(await old).toBeNull();
  expect(fetchSignedInUser()).toBe(next);
  replies[1](Response.json({ user_id: 'new' }));
  expect(await next).toEqual({ user_id: 'new' });
  expect(send).toHaveBeenCalledTimes(2);
});

it('invalidates pending reads on logout even if the same local token returns', async () => {
  const { replies, token } = browser();
  token.value = 'admin';
  const read = fetchSignedInUser();
  const logout = signOut();
  replies[1](Response.json({ success: true }));
  await logout;
  expect(token.value).toBe('');
  token.value = 'admin';
  replies[0](Response.json({ user_id: 'old' }));
  expect(await read).toBeNull();
});

it('discards a changed sign-in without waiting for another read and keeps anonymous requests independent', async () => {
  const { replies, send } = browser();
  const old = fetchSignedInUser();
  document.cookie = '';
  replies[0](Response.json({ user_id: 'old' }));
  expect(await old).toBeNull();
  const anonymous = [fetchSignedInUser(), fetchSignedInUser()];
  expect(send).toHaveBeenCalledTimes(3);
  replies[1](new Response(null, { status: 401 }));
  replies[2](new Response(null, { status: 401 }));
  expect(await Promise.all(anonymous)).toEqual([null, null]);
});

it('shares page and navigation checks, clears both on switch and stops watching on unmount', async () => {
  const { replies, send, token } = browser();
  const nav = vi.fn(), page = vi.fn(), onAnonymous = vi.fn();
  const stopNav = watchSignedInUser(nav);
  const stopPage = watchSignedInUser(page, { revalidate: true, onAnonymous });
  const first = fetchSignedInUser();
  replies[0](Response.json({ user_id: 'first' }));
  await first;
  window.dispatchEvent(new Event('focus'));
  const focus = fetchSignedInUser();
  replies[1](Response.json({ user_id: 'first', is_admin: true }));
  await focus;
  expect(nav).toHaveBeenCalledTimes(1);
  expect(page).toHaveBeenLastCalledWith({ user_id: 'first', is_admin: true });
  token.value = 'different';
  window.dispatchEvent(new Event('storage'));
  expect(nav).toHaveBeenLastCalledWith(null);
  expect(page).toHaveBeenLastCalledWith(null);
  expect(onAnonymous).not.toHaveBeenCalled();
  const switched = fetchSignedInUser();
  stopNav();
  replies[2](new Response(null, { status: 401 }));
  await switched;
  expect(onAnonymous).toHaveBeenCalledTimes(1);
  expect(nav).toHaveBeenCalledTimes(2);
  stopPage();
  window.dispatchEvent(new Event('focus'));
  expect(send).toHaveBeenCalledTimes(3);
});
