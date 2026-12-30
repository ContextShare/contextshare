'use client';

import { uiAuthHeaders } from '@/lib/client-auth';

/** Invalidate account-bound UI and any pending work on a sign-in change. */
export function watchAccount(onChange: () => void) {
  const headers = uiAuthHeaders();
  const controller = new AbortController();
  const signal = controller.signal;
  function current() {
    if (signal.aborted) return false;
    const next = uiAuthHeaders();
    if (next.Authorization === headers.Authorization && next['X-PCP-CSRF'] === headers['X-PCP-CSRF']) return true;
    controller.abort();
    onChange();
    return false;
  }
  window.addEventListener('focus', current, { signal });
  window.addEventListener('pageshow', current, { signal });
  window.addEventListener('storage', current, { signal });
  return { headers, signal, current, close: () => controller.abort() };
}
