'use client';

import { useEffect, useRef, useState } from 'react';
import { submitChange, type ChangeAction } from '@/lib/client-request';

/** Only the form that started a change may apply its response or redirect the browser. */
export function useFormChange<T extends object = object>(url: string, action: Omit<ChangeAction<T>, 'signal'>) {
  const pending = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(init: () => RequestInit, onSuccess: (data: T) => void) {
    if (pending.current) return;
    pending.current = new AbortController();
    const { signal } = pending.current;
    setBusy(true);
    setError('');
    try {
      await submitChange<T>({ ...action, signal }, () => fetch(url, { ...init(), signal }), setError, onSuccess);
    } finally {
      pending.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { busy, error, setError, submit };
}
