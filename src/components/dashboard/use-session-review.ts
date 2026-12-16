import { useCallback, useEffect, useRef, useState } from 'react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import type { StatEvent } from '@/lib/stats/timeline.mjs';
import type { DecisionWait } from '@/lib/stats/activity.mjs';
import type { Message } from './types';

type Review = {
  decisionWaits: DecisionWait[];
  progress: number;
  messages: Message[];
  events: StatEvent[] | null;
  busy: boolean;
  error: string;
  notice: string;
};
const empty: Review = { messages: [], events: null, decisionWaits: [], progress: 0, busy: false, error: '', notice: '' };

class ResponseError extends Error {
  constructor(readonly status: number) { super('Session data unavailable'); }
}

// Never render a partially downloaded timeline as a session total.
async function readPages(get: (path: string) => Promise<unknown>, messages: Message[], progress: (n: number) => void) {
  const anchors = new Set(messages.map(message => message.id));
  const events: StatEvent[] = [];
  let decisionWaits: DecisionWait[] = [];
  let after = '';
  let count = 0;
  for (;;) {
    const page = await get('stats' + (after ? '?after=' + after : '')) as {
      disabled?: boolean; events: StatEvent[]; next: string | null; decision_waits?: DecisionWait[];
    };
    if (page?.disabled === true) return null;
    if (!Array.isArray(page?.events) || page.events.length > 200) throw new Error();
    if (!after && Array.isArray(page.decision_waits)) {
      if (page.decision_waits.length > 50000) throw new Error();
      decisionWaits = page.decision_waits.map(({start_ms, end_ms}) => ({start_ms, end_ms}));
    }
    count += page.events.length;
    if (count > 50000) throw new Error();
    for (const event of page.events) if (anchors.has(event.message_id)) events.push(event);
    if (page.next === null) return {events, decisionWaits};
    progress(count);
    if (!page.events.length || typeof page.next !== 'string' || !/^[a-f0-9]{64}$/.test(page.next) || page.next <= after) {
      throw new Error();
    }
    after = page.next;
  }
}

// The workspace is keyed by session ID. Changes to Approvals invalidate
// the open timeline without restarting a collapsed transcript request.
export function useSessionReview(id: string | undefined, enabled: boolean, open: boolean, denied: (id: string, status: number) => void) {
  const approvalsEnabled = useComponentEnabled('contextapproval');
  const includeDecisionWaits = open && approvalsEnabled;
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
        if (!open) return;
        let events: StatEvent[] = [];
        let decisionWaits: DecisionWait[] = [];
        let notice = '';
        try {
          const pages = await readPages(get, messages, count => {
            if (current()) setReview(old => ({...old, progress: count}));
          });
          if (!current()) return;
          if (pages === null) {
            setDisabled(true);
            setReview({ ...empty, messages });
            return;
          }
          events = pages.events;
          if (includeDecisionWaits) decisionWaits = pages.decisionWaits;
        } catch (error) {
          if (!current()) return;
          if (error instanceof ResponseError) {
            // A missing route on a previous server and a deleted session can
            // both return 404. Recheck the transcript once, without retrying stats.
            if ([401, 403, 404].includes(error.status)) messages = await transcript();
          }
          notice = 'Session stats are unavailable. Showing message timestamps only.';
        }
        if (current()) setReview({ ...empty, messages, events, decisionWaits, notice });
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
  }, [id, open, includeDecisionWaits, revision, denied]);

  // Drop old waits in this render, before the replacement request starts.
  return { ...review, decisionWaits: includeDecisionWaits ? review.decisionWaits : empty.decisionWaits, refresh, revision, disabled };
}
