'use client';

import { useEffect, useRef, useState } from 'react';

/** Track the most recent copy operation without storing the copied content. */
export function useCopyFeedback(duration = 1500) {
  const [result, setResult] = useState<{ copied?: string; failed?: boolean }>({});
  const latest = useRef(0);
  useEffect(() => {
    if (!result.copied) return;
    const timer = window.setTimeout(() => setResult({}), duration);
    return () => window.clearTimeout(timer);
  }, [result, duration]);

  async function copy(text: string, label = 'copied') {
    const id = ++latest.current;
    try {
      await navigator.clipboard.writeText(text);
      if (id === latest.current) setResult({ copied: label });
    } catch {
      if (id === latest.current) setResult({ failed: true });
    }
  }

  return { ...result, copy, reset: () => setResult({}) };
}
