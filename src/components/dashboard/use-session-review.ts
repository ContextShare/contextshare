import { useCallback, useEffect, useRef, useState } from 'react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { StatEvent } from '@/lib/stats/timeline.mjs';
import type { Message } from './types';

type Review = {
  messages: Message[];
  events: StatEvent[] | null;
  busy: boolean;
  error: string;
  notice: string;
};
const empty: Review = { messages: [], events: null, busy: false, error: '', notice: '' };

class ResponseError extends Error {
  constructor(readonly status: number) { super('Session data unavailable'); }
}

// Never render a partially downloaded timeline as a session total.
async function readPages(get: (path: string) => Promise<unknown>, messages: Message[]) {
  const anchors = new Set(messages.map(message => message.id));
  const events: StatEvent[] = [];
  let after = '';
  let count = 0;
  for (;;) {
    const page = await get('stats' + (after ? '?after=' + after : '')) as { disabled?: boolean; events: StatEvent[]; next: string | null };
    if (page?.disabled === true) return null;
    if (!Array.isArray(page?.events) || page.events.length > 200) throw new Error();
    count += page.events.length;
    if (count > 50000) throw new Error();
    for (const event of page.events) if (anchors.has(event.message_id)) events.push(event);
    if (page.next === null) return events;
    if (!page.events.length || typeof page.next !== 'string' || !/^[a-f0-9]{64}$/.test(page.next) || page.next <= after) {
      throw new Error();
    }
    after = page.next;
  }
}

// The workspace is keyed by session ID. Only explicit refreshes, edits,
// opening the dock or returning to it can start a new snapshot.
export function useSessionReview(id: string | undefined, enabled: boolean, open: boolean, denied: (id: string, status: number) => void) {
  const [review, setReview] = useState(empty);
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
      setReview(value => ({ ...value, busy: false, events: null, notice: '' }));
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
      setReview(old => ({ ...old, events: null, busy: true, error: '', notice: '' }));
      try {
        let messages = await transcript();
        if (!current()) return;
        complete.current = revision;
        setReview({ ...empty, messages, busy: open });
        if (!open) return;
        let events: StatEvent[] = [];
        let notice = '';
        try {
          const pages = await readPages(get, messages);
          if (!current()) return;
          if (pages === null) {
            setDisabled(true);
            setReview({ ...empty, messages });
            return;
          }
          events = pages;
        } catch (error) {
          if (!current()) return;
          if (error instanceof ResponseError) {
            // A missing route on a previous server and a deleted session can
            // both return 404. Recheck the transcript once, without retrying stats.
            if ([401, 403, 404].includes(error.status)) messages = await transcript();
          }
          notice = 'Session stats are unavailable. Showing message timestamps only.';
        }
        if (current()) setReview({ ...empty, messages, events, notice });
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
  }, [id, open, revision, denied]);

  return { ...review, refresh, disabled };
}
