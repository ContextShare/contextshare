'use client';

import { useMemo, useState } from 'react';
import { useVisibleRead } from '@cdk/visible-read';
import { BREAK_GLASS_STORAGE_KEY, browserSession, csrfCookie, sameUiAccount, uiAuthHeaders } from '@/lib/client-auth';

/** A UI read, including break-glass views, stays with the account that opened this panel. */
export function useUiRead<S extends string | object, T>(scope: S | null,
  read: (scope: S, signal: AbortSignal, headers: Record<string, string>) => Promise<T>,
  { delayMs, timeoutMs }: { delayMs?: number; timeoutMs?: number } = {}) {
  const [reader] = useState(browserSession);
  return useVisibleRead(scope, async signal => {
    if (delayMs) await new Promise<void>(resolve => {
      const timer = window.setTimeout(resolve, delayMs);
      signal.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
    });
    // A search may have been cancelled or the user may have signed out while typing.
    if (scope === null || signal.aborted || document.hidden || !reader?.current()) throw new Error();
    return { data: await read(scope, signal, uiAuthHeaders()), current: reader.current };
  }, { timeoutMs });
}

/** Automatic refreshes stay bound to the initial reader until the user explicitly retries. */
export function usePersonalRead<T>(scope: string | null, timeoutMs: number, read: (signal: AbortSignal) => Promise<T>) {
  const [attempt, retry] = useState(0);
  const key = scope === null ? null : JSON.stringify([scope, attempt]);
  const reader = useMemo(() => key === null ? undefined : browserSession(), [key]);
  const { data, failed } = useVisibleRead(key, async signal => {
    if (!reader?.personal || !reader.current()) throw new Error();
    return { data: await read(signal), current: reader.current };
  }, { timeoutMs });
  return { data, failed, refresh: () => retry(n => n + 1) };
}

function watchIdentity(matches: () => boolean, onChange: () => void) {
  const controller = new AbortController();
  const signal = controller.signal;
  function invalidate() {
    if (signal.aborted) return;
    controller.abort();
    onChange();
  }
  function current() {
    if (!signal.aborted && !matches()) invalidate();
    return !signal.aborted;
  }
  window.addEventListener('pageshow', current, { signal });
  return { signal, current, invalidate, close: () => controller.abort() };
}

/** Invalidate account-bound UI and any pending work on a sign-in change. */
export function watchAccount(onChange: () => void) {
  const headers = uiAuthHeaders();
  const { signal, current, close } = watchIdentity(() => sameUiAccount(headers), onChange);
  window.addEventListener('focus', current, { signal });
  window.addEventListener('storage', current, { signal });
  return { headers, signal, current, close };
}

/** Clear private pages before reloading. Poll only the local cookie, never the transcript. */
export function watchPageIdentity(clear: () => void) {
  const csrf = csrfCookie();
  const { signal, current, invalidate, close } = watchIdentity(() => csrfCookie() === csrf, () => {
    clear();
    window.location.reload();
  });
  const timer = window.setInterval(current, 2000);
  signal.addEventListener('abort', () => window.clearInterval(timer), { once: true });
  document.addEventListener('visibilitychange', current, { signal });
  window.addEventListener('storage', event => {
    if (!event.key || event.key === BREAK_GLASS_STORAGE_KEY) invalidate();
  }, { signal });
  return { signal, current, close };
}
