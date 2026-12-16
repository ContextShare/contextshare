'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';

type Result<T> = { status: 'ready'; data: T } |
  { status: 'loading' | 'failed' | 'missing' | 'denied' };

// No shared prompt cache. Clear confidential views when the tab is hidden,
// recheck on return and discard replies from a previous selection or login.
export function useRules<T>(url: string) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Result<T>>({ status: 'loading' });

  useEffect(() => {
    let active: AbortController | undefined;
    function clear() {
      active?.abort();
      active = undefined;
      setState({ status: 'loading' });
    }
    async function load() {
      clear();
      if (document.hidden) return;
      const controller = new AbortController();
      active = controller;
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const headers = uiAuthHeaders();
        const response = await fetch(url, {
          cache: 'no-store', redirect: 'error', headers, signal: controller.signal,
        });
        const data = response.ok ? await response.json() as T : undefined;
        if (active !== controller) return;
        const current = uiAuthHeaders();
        if (headers.Authorization !== current.Authorization || headers['X-PCP-CSRF'] !== current['X-PCP-CSRF']) {
          setState({ status: 'denied' });
          refreshComponentSettings();
        } else if (response.status === 401) {
          setState({ status: 'denied' });
          router.replace('/login?next=/rules');
        } else if (response.status === 403 || response.status === 409) {
          setState({ status: 'denied' });
          refreshComponentSettings();
        } else if (response.status === 404) {
          setState({ status: 'missing' });
        } else if (data !== undefined) {
          setState({ status: 'ready', data });
        } else {
          setState({ status: 'failed' });
        }
      } catch {
        if (active === controller) setState({ status: 'failed' });
      } finally {
        window.clearTimeout(timeout);
      }
    }
    const refresh = () => { void load(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', restored);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', restored);
      active?.abort();
      active = undefined;
    };
  }, [url, attempt, router]);

  return { state, refresh: () => setAttempt(value => value + 1) };
}
