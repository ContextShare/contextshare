'use client';

import { useEffect, useMemo, useState } from 'react';
import { breakGlassToken, csrfCookie } from '@/lib/client-auth';

export const inboxChange = 'pcp:notification-inbox-changed';
const accessLost = 'pcp:notification-access-lost';
export type NotificationApi = <T>(path: string, method?: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
  body?: object, signal?: AbortSignal) => Promise<T>;

export class NotificationProblem extends Error {}

// Bind reads and edits to the login that opened the panel. A different
// account in another tab must never inherit a stale editor or its contents.
export function useNotificationApi(scope: 'personal' | 'smtp' = 'personal'): NotificationApi | null {
  const [session] = useState(csrfCookie);
  const [token] = useState(() => scope === 'smtp' ? breakGlassToken() : '');
  const [unavailable, setUnavailable] = useState(!session && !token);
  useEffect(() => {
    function clear() { setUnavailable(true); }
    function check() { if (csrfCookie() !== session || breakGlassToken() !== token) clear(); }
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('storage', check);
    window.addEventListener(accessLost, clear);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('storage', check);
      window.removeEventListener(accessLost, clear);
    };
  }, [session, token]);
  return useMemo(() => {
    if (unavailable) return null;
    const request: NotificationApi = async (path, method = 'GET', body, signal) => {
      if (scope === 'smtp' && path !== 'smtp') throw new Error('Expected the SMTP settings endpoint');
      const current = () => csrfCookie() === session && breakGlassToken() === token;
      if (!current()) {
        setUnavailable(true);
        throw new Error('Session changed');
      }
      // Keep forms dismissible when a gateway stops responding. An interrupted
      // test or write must never be repeated automatically.
      const pending = new AbortController();
      const abort = () => pending.abort();
      if (signal?.aborted) abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = window.setTimeout(abort, method === 'GET' ? 12000 : 30000);
      try {
        const response = await fetch('/api/v1/notifications/' + path, {
          method, signal: pending.signal, cache: 'no-store', redirect: 'error', credentials: 'same-origin',
          headers: {
            ...(session ? { 'X-PCP-CSRF': session } : {}),
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        if (response.status === 401 || response.status === 403) {
          if (current()) window.dispatchEvent(new Event(accessLost));
          throw new Error('Sign in required');
        }
        const result = await response.json();
        if (!current() || pending.signal.aborted) throw new Error('Session or request changed');
        if (!response.ok) {
          if (response.status === 429) throw new NotificationProblem('Notification request rate exceeded. Wait a minute before trying again.');
          if (typeof result.error === 'string' && result.error.length <= 180 && response.status < 500) {
            throw new NotificationProblem(result.error);
          }
          throw new Error('Notification service unavailable');
        }
        return result;
      } catch (error) {
        if (pending.signal.aborted && !signal?.aborted) {
          throw new NotificationProblem('The notification request timed out. Refresh settings or delivery history before retrying.');
        }
        throw error;
      } finally {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (!current()) setUnavailable(true);
      }
    };
    return request;
  }, [session, token, scope, unavailable]);
}
