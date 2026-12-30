'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { browserSession } from '@/lib/client-auth';
import { useComponentSettingsState } from '@/lib/use-component-settings';

/** Each component decides whether hiding its private view should also discard drafts. */
export function useComponentPage(login: string | (() => string)) {
  const router = useRouter();
  const state = useComponentSettingsState();
  const [visible, setVisible] = useState(false);
  const suspended = useRef(false);
  useEffect(() => {
    const events = new AbortController();
    const options = {signal: events.signal};
    function show() {
      if (suspended.current) return;
      if (browserSession()) return setVisible(!document.hidden);
      setVisible(false);
      router.replace(typeof login === 'string' ? login : login());
    }
    document.addEventListener('visibilitychange', show, options);
    window.addEventListener('pagehide', () => { suspended.current = true; setVisible(false); }, options);
    window.addEventListener('pageshow', () => { suspended.current = false; show(); }, options);
    window.addEventListener('storage', show, options);
    show();
    return () => events.abort();
  }, [router, state.settings, login]);
  return {...state, visible};
}
