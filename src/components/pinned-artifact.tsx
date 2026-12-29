'use client';

import { useEffect, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import {
  matchesPin, previewLink, previewSource, type PreviewDocument, type PreviewSource,
} from '@/lib/artifact-preview';

type Load = {key: string; doc?: PreviewDocument; error?: string};

// Fetch only this revision. Don't list other files or keep a preview on
// screen across navigation, a sign-in change or a backgrounded tab.
export function usePinnedArtifact(source: PreviewSource, enabled = true) {
  const key = previewLink(source);
  const [state, setState] = useState<Load>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) { setState(undefined); return; }
    const target = previewSource(new URLSearchParams(key.split('?')[1]));
    const error = 'Preview unavailable. Artifacts could not verify this revision or your access to it.';
    if (!target) { setState({key,error}); return; }
    const {pin} = target;
    const path = previewLink(target, true);
    const identity = uiAuthHeaders()['X-PCP-CSRF'];
    let controller: AbortController | undefined;
    const authorized = () => {
      const headers = uiAuthHeaders();
      return !!identity && !headers.Authorization && headers['X-PCP-CSRF'] === identity;
    };
    function hide() {
      controller?.abort();
      controller = undefined;
      setState(undefined);
    }
    async function refresh() {
      hide();
      if (document.hidden) return;
      if (!authorized()) { setState({key,error}); return; }
      const request = new AbortController();
      controller = request;
      const timeout = window.setTimeout(() => request.abort(), 30000);
      try {
        const response = await fetch(path, {cache:'no-store', redirect:'error', credentials:'same-origin',
          referrerPolicy:'no-referrer', signal:request.signal});
        if (!response.ok) throw new Error();
        const doc: unknown = await response.json();
        if (!matchesPin(doc,pin)) throw new Error();
        // The server verifies bytes on every read. Recheck independently
        // before rendering in a browser with Web Crypto (HTTPS or loopback).
        if (window.crypto.subtle) {
          const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(doc.content));
          if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('') !== pin.sha256) throw new Error();
        }
        if (!authorized() || request.signal.aborted) throw new Error();
        if (controller === request && !document.hidden) setState({key,doc});
      } catch {
        if (controller === request && !document.hidden) setState({key,error});
      } finally { window.clearTimeout(timeout); }
    }
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',refresh);
    window.addEventListener('storage',refresh);
    void refresh();
    return () => {
      controller?.abort();
      controller = undefined;
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',refresh);
      window.removeEventListener('storage',refresh);
    };
  },[key,enabled,attempt]);
  const current = enabled && state?.key === key ? state : undefined;
  return {doc: current?.doc, error: current?.error, reload: () => retry(n => n+1)};
}
