'use client';

import { useEffect, useState } from 'react';
import type { NotificationApi } from './client';

// Keep the previous result during a refresh so the trigger can retain focus.
// Compare the revision during render to lock stale editors before effects run.
export function useNotificationRead<T extends object>(api: NotificationApi, path: string, revision: unknown) {
  const [data, setData] = useState<T>();
  const [settled, setSettled] = useState<{ api: NotificationApi; path: string; revision: unknown }>();
  useEffect(() => {
    const controller = new AbortController();
    function finish(result?: T) {
      if (controller.signal.aborted) return;
      setData(result);
      setSettled({ api, path, revision });
    }
    api<T>(path, 'GET', undefined, controller.signal).then(finish, () => finish());
    return () => controller.abort();
  }, [api, path, revision]);

  const current = settled?.api === api ? settled : undefined;
  const loading = !current || current.path !== path || current.revision !== revision;
  return { data: current && data, setData, loading, failed: !loading && !data };
}
