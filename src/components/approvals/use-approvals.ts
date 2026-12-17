import { useSitePreferences } from '@/components/site-preferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalItem, HumanRequest } from '@/lib/approval/contract';
import { BREAK_GLASS_STORAGE_KEY, csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { completeReview, reviewVisible, type BatchResult, type ResponseAction, type Review, type ReviewPlan } from './inbox';
import type { Preview } from './review';

type Inbox = {
  component: { enabled: boolean; reason: string | null };
  items: ApprovalItem[];
};
type Request = { controller: AbortController; exclusive: boolean };
const success = {
  answer: 'Approval saved your choice for this revision.',
  clarify: 'Approval sent your question to the agent for clarification.',
  local: 'Approval closed the remote request. Continue on the original device.',
};
const guidance = new Map([
  ['STALE_REVISION', 'The agent revised this question. Review the new options before submitting again.'],
  ['NO_LONGER_OPEN', 'The question is no longer open. Check the latest decision and status.'],
  ['ALREADY_HANDLED', 'Someone already responded. Check the latest decision and status.'],
  ['CANNOT_CLARIFY', 'The agent cannot accept another clarification for this question.'],
  ['WAIT_EXPIRED', 'The question or agent connection expired. Check the latest status.'],
  ['PREVIEW_REQUIRED', 'The preview changed or expired. Choose Approve all recommended again.'],
  ['OWNER_SIGN_IN_REQUIRED', 'Sign in as the owner of the questions to review them.'],
]);

export function useApprovals(initialId: string) {
  const { approvalsSeconds } = useSitePreferences();
  // Search links can point outside the recent history window.
  const inboxUrl = '/api/v1/approvals' + (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(initialId)
    ? '?id=' + encodeURIComponent(initialId) : '');
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<BatchResult | null>(null);
  const pending = useRef<Request | null>(null);
  const csrf = useRef('');

  // A write can supersede a poll, but its follow-up authorization check
  // must finish before another action or refresh can replace it.
  const request = useCallback(async <T,>(action?: HumanRequest, manual = false, revalidate = false): Promise<T | null> => {
    if (pending.current?.exclusive || (!action && !manual && pending.current)) return null;
    pending.current?.controller.abort();
    const controller = new AbortController();
    pending.current = { controller, exclusive: !!action || revalidate };
    const current = () => pending.current?.controller === controller;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    const consequence = !action ? 'Unable to refresh questions'
      : action.action === 'preview' ? 'Unable to preview recommendations' : 'Unable to verify the response';
    const moduleProcess = `Approval / ${action?.action ?? 'inbox'}`;
    const reject = action ? setError : setReadError;
    if (action || revalidate) setBusy(true);
    if (action) {
      setNotice('');
      setRefreshing(false);
    } else if (manual) setRefreshing(true);
    try {
      if (csrf.current !== csrfCookie()) { window.location.reload(); return null; }
      const response = await fetch(action ? '/api/v1/approvals' : inboxUrl, {
        cache: 'no-store', signal: controller.signal, redirect: 'error',
        method: action ? 'POST' : 'GET',
        headers: { ...uiAuthHeaders(), ...(action && { 'Content-Type': 'application/json' }) },
        body: action ? JSON.stringify(action) : undefined,
      });
      const data = await readJsonResponse(response, { consequence, moduleProcess, fallbackCause: 'expected a JSON response' });
      if (!current()) return null;
      if (csrf.current !== csrfCookie()) { window.location.reload(); return null; }
      if (response.status === 401) {
        window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
      }
      if (!response.ok || data?.error) {
        const hint = guidance.get(data?.code);
        reject(hint ? diagnosticMessage({ consequence, moduleProcess, cause: hint })
          : data?.error || diagnosticMessage({ consequence, moduleProcess, cause: `HTTP ${response.status}` }));
        if (!action || response.status === 401 || response.status === 403 || response.status === 404) setInbox(null);
        else if ('id' in action && response.status === 409) {
          setInbox(value => value && { ...value, items: value.items.filter(row => row.id !== action.id) });
        }
        setPreview(null);
        setResult(null);
        return null;
      }
      setReadError('');
      if (manual || action) setError('');
      return data as T;
    } catch (err) {
      if (!current()) return null;
      reject(diagnosticMessage({ consequence, moduleProcess,
        cause: controller.signal.aborted ? 'request timed out after 15 seconds' : errorCause(err) }));
      setInbox(null);
      setPreview(null);
      setResult(null);
      return null;
    } finally {
      window.clearTimeout(timer);
      if (current()) {
        pending.current = null;
        setBusy(false);
        setRefreshing(false);
      }
    }
  }, [inboxUrl]);

  const refresh = useCallback(async (manual = false, revalidate = false) => {
    const board = await request<Inbox>(undefined, manual, revalidate);
    if (!board) return null;
    if (!board.component?.enabled || !Array.isArray(board.items)) {
      setPreview(null);
      setResult(null);
      setInbox(null);
      setReadError(board.component?.reason || 'Unable to load approvals. The Approval inbox returned an unsupported response.');
      return null;
    }
    setInbox(board);
    // Do not keep withdrawn questions on screen if access changes during review.
    setPreview(value => value && reviewVisible(value.rows, board.items) ? value : null);
    return board;
  }, [request]);

  useEffect(() => {
    csrf.current = csrfCookie();
    function onStorage(event: StorageEvent) {
      if (!event.key || event.key === BREAK_GLASS_STORAGE_KEY) window.location.reload();
    }
    function poll() { if (!document.hidden) void refresh(); }
    void refresh();
    const timer = window.setInterval(poll, approvalsSeconds * 1000);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', poll);
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [refresh, approvalsSeconds]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function respond(action: ResponseAction) {
    const saved = await request<{ item: ApprovalItem }>(action);
    if (saved) {
      setNotice(success[action.action]);
      setInbox(value => value && { ...value, items: value.items.map(item => item.id === action.id ? saved.item : item) });
    }
    await refresh(false, true);
  }

  async function reviewRecommendations(plan: ReviewPlan, scope: string) {
    const { rows, requested } = plan;
    if (!requested.length) return;
    const reply = await request<Review>({ action: 'preview', items: requested.map(({ id, revision }) => ({ id, revision })) });
    // A skip may indicate lost access. Hide cached details while the inbox
    // is rechecked, without inferring authority from the human-readable reason.
    if (reply?.skipped?.length || requested.length !== rows.length) setInbox(null);
    const current = await refresh(false, true);
    if (!reply || !current) return;
    const review = completeReview(plan, reply);
    if (!review || !reviewVisible(rows, current.items)) {
      setError('Unable to confirm recommendations. The Approval preview no longer matches the inbox. Choose Approve all recommended again.');
      return;
    }
    setPreview({ rows, review, scope });
  }

  async function confirm() {
    if (!preview) return;
    const { preview_id, eligible } = preview.review;
    const batch = await request<BatchResult>({ action: 'confirm', preview_id, items: eligible });
    setPreview(null);
    // A successful confirmation can include rows whose owner just changed.
    // Never render results against the inbox that preceded the confirmation.
    if (batch?.skipped.length) setInbox(null);
    const current = await refresh(false, true);
    if (current) setResult(batch);
  }

  return {
    inbox, busy, refreshing, error: readError || error, notice, preview, result, refresh, respond, reviewRecommendations, confirm,
    dismiss: () => { setNotice(''); setError(''); },
    close: () => { if (!busy) { setPreview(null); setResult(null); } },
  };
}
