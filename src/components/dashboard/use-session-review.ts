import { useCallback, useEffect, useRef, useState } from 'react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { Message } from './types';

export type ReportSource<T> = {
  read(get: (path: string) => Promise<unknown>, messages: Message[], progress: (count: number) => void): Promise<T | null>;
  unavailable: T;
};

type Review<T> = {
  source: ReportSource<T> | null;
  report: T | null;
  progress: number;
  messages: Message[];
  busy: boolean;
  error: string;
};
const empty: Review<never> = { messages: [], report: null, source: null, progress: 0, busy: false, error: '' };

class ResponseError extends Error {
  constructor(readonly status: number) { super('Session data unavailable'); }
}

// The workspace is keyed by session ID. Load any supplemental report with the
// same authenticated reader and cancellation boundary as its transcript.
export function useSessionReview<T>(id: string | undefined, enabled: boolean, source: ReportSource<T> | null,
  denied: (id: string, status: number) => void) {
  const open = source !== null;
  const [review, setReview] = useState<Review<T>>(empty);
  const [disabled, setDisabled] = useState(false);
  const [revision, setRevision] = useState(0);
  const complete = useRef(-1);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  // A disabled response can arrive before account settings are refreshed.
  // Allow the account control to re-enable this session without navigating.
  useEffect(() => { if (!enabled) setDisabled(false); }, [enabled]);

  useEffect(() => {
    if (!open) return;
    function returned() { if (!document.hidden) refresh(); }
    function restored(event: PageTransitionEvent) { if (event.persisted) returned(); }
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('pageshow', restored);
    return () => {
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('pageshow', restored);
    };
  }, [open, refresh]);

  useEffect(() => {
    if (!id) return;
    if (!open && complete.current === revision) {
      setReview(value => ({ ...empty, messages: value.messages }));
      return;
    }
    const sessionId = id;
    const base = '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/';
    const controller = new AbortController();
    const csrf = csrfCookie();
    let active = true;
    function current() {
      if (!active) return false;
      if (csrf === csrfCookie()) return true;
      active = false;
      setReview(empty);
      window.location.reload();
      return false;
    }
    async function get(path: string): Promise<unknown> {
      if (!current()) throw new Error();
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(base + path, {
          signal: controller.signal, cache: 'no-store', redirect: 'error', headers: uiAuthHeaders(),
        });
        if (!response.ok) throw new ResponseError(response.status);
        return await response.json();
      } finally {
        window.clearTimeout(timer);
      }
    }
    async function transcript() {
      const data = await get('review') as { messages: Array<Message & { sessionId?: string; session_id?: string }> };
      if (!Array.isArray(data?.messages) || data.messages.some(message =>
        (message.sessionId !== undefined && message.sessionId !== sessionId) ||
        (message.session_id !== undefined && message.session_id !== sessionId))) throw new Error();
      return data.messages.sort((a, b) => a.ordinal - b.ordinal);
    }
    async function load() {
      setReview(old => ({ ...empty, messages: old.messages, busy: true }));
      try {
        let messages = await transcript();
        if (!current()) return;
        complete.current = revision;
        setReview({ ...empty, messages, busy: open });
        if (!source) return;
        let report: T | null;
        try {
          report = await source.read(get, messages, count => {
            if (current()) setReview(old => ({...old, progress: count}));
          });
          if (!current()) return;
          if (report === null) {
            setDisabled(true);
            setReview({ ...empty, messages });
            return;
          }
        } catch (error) {
          if (!current()) return;
          if (error instanceof ResponseError) {
            // A missing route on a previous server and a deleted session can
            // both return 404. Recheck the transcript once, without retrying the report.
            if ([401, 403, 404].includes(error.status)) messages = await transcript();
          }
          report = source.unavailable;
        }
        if (current()) setReview({ ...empty, messages, source, report });
      } catch (error) {
        if (!current()) return;
        if (error instanceof ResponseError && [401, 403, 404].includes(error.status)) {
          setReview(empty);
          denied(sessionId, error.status);
          return;
        }
        setReview({ ...empty, error: 'Unable to load messages. The session review request failed. Refresh to retry.' });
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [id, open, source, revision, denied]);

  // Hide the previous scope's data before the replacement request starts.
  return { ...review, report: source === review.source ? review.report : null, refresh, revision, disabled };
}
