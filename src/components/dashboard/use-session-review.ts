import { useCallback, useEffect, useRef, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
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
  denied: (id: string, status: number) => void, recordingVersion?: string) {
  const open = source !== null;
  const [review, setReview] = useState<Review<T>>(empty);
  const [disabled, setDisabled] = useState(false);
  const [revision, setRevision] = useState(0);
  const complete = useRef<{ revision: number; recordingVersion?: string; cursor?: string; messages: Message[] }>();
  const [retry, setRetry] = useState(0);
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
    const prior = complete.current;
    const live = prior?.revision === revision && prior.recordingVersion !== recordingVersion;
    if (!open && prior?.revision === revision && !live) {
      setReview(value => ({ ...empty, messages: value.messages }));
      return;
    }
    const sessionId = id;
    const base = '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/';
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    let retryTimer: number | undefined;
    let active = true;
    function current() {
      if (!active) return false;
      const next = uiAuthHeaders();
      if (next.Authorization === headers.Authorization && next['X-PCP-CSRF'] === headers['X-PCP-CSRF']) return true;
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
          signal: controller.signal, cache: 'no-store', redirect: 'error', headers,
        });
        if (!response.ok) throw new ResponseError(response.status);
        return await response.json();
      } finally {
        window.clearTimeout(timer);
      }
    }
    async function transcript(incremental = false) {
      const after = incremental && prior?.cursor && prior.messages.at(-1)?.ordinal;
      const path = after ? 'review?after=' + after + '&cursor=' + encodeURIComponent(prior!.cursor!) : 'review';
      const data = await get(path) as {
        messages: Array<Message & { sessionId?: string; session_id?: string }>; append?: boolean; cursor?: string;
      };
      if (!Array.isArray(data?.messages) || data.messages.some(message =>
        (message.sessionId !== undefined && message.sessionId !== sessionId) ||
        (message.session_id !== undefined && message.session_id !== sessionId))) throw new Error();
      const rows = data.messages.sort((a, b) => a.ordinal - b.ordinal);
      if (data.append && (!after || (rows.length && rows[0].ordinal <= after))) throw new Error();
      const messages = data.append ? prior!.messages.concat(rows) : rows;
      if (current()) complete.current = { revision, recordingVersion, cursor: data.cursor, messages };
      return messages;
    }
    async function load() {
      if (!live) setReview(old => ({ ...empty, messages: old.messages, busy: true }));
      try {
        let messages = await transcript(live);
        if (!current()) return;
        // Publish the transcript even when an optional multi-page Stats
        // report is still downloading or gets superseded by another upload.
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
          complete.current = undefined;
          setReview(empty);
          denied(sessionId, error.status);
          return;
        }
        if (live) {
          // Preserve the existing editor, scroll position and timeline on a
          // transient failure. Retry even when this was the very last upload.
          complete.current = prior;
          retryTimer = window.setTimeout(() => setRetry(value => value + 1), 5000);
          return;
        }
        setReview({ ...empty, error: 'Unable to load messages. The session review request failed. Refresh to retry.' });
      }
    }
    void load();
    return () => { active = false; window.clearTimeout(retryTimer); controller.abort(); };
  }, [id, open, source, revision, denied, recordingVersion, retry]);

  // Hide the previous scope's data before the replacement request starts.
  return { ...review, report: source === review.source ? review.report : null, refresh, revision, disabled };
}
