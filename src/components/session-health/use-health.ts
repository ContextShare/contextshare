'use client';

import { useCallback, useEffect, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import type { OutcomeUpdate, SessionHealth } from '@/lib/session-health/contract';
import type { Message } from '../dashboard/types';

type Status = 'loading' | 'ready' | 'changed' | 'hidden' | 'failed';
type Result = {status: Status; items?: Map<string,SessionHealth>};
const loading: Result = {status:'loading'};
const hidden: Result = {status:'hidden'};
const path = (id: string) => '/api/v1/sessions/' + encodeURIComponent(id) + '/health';

async function reviewDigest(messages: Message[]) {
  // Use exactly the order and keys of syncSnapshotHash. The API returns
  // a decision revision only for the transcript the owner has loaded.
  const text = JSON.stringify(messages.map(({role,content,ordinal}) => ({role,content,ordinal})));
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('');
}

async function request(controller: AbortController, url: string, review?: Message[], update?: OutcomeUpdate): Promise<Result> {
  const auth = uiAuthHeaders();
  const current = () => {
    const next = uiAuthHeaders();
    return !controller.signal.aborted && !document.hidden && !next.Authorization &&
      auth['X-PCP-CSRF'] && next['X-PCP-CSRF'] === auth['X-PCP-CSRF'];
  };
  if (auth.Authorization || !current()) return hidden;
  const timeout = window.setTimeout(() => controller.abort(), 20_000);
  try {
    const headers = {...auth};
    if (review) headers['X-PCP-Review-Digest'] = await reviewDigest(review);
    if (update) headers['Content-Type'] = 'application/json';
    if (!current()) return hidden;
    const response = await fetch(url, {cache:'no-store',redirect:'error',signal:controller.signal,headers,
      method:update ? 'PUT' : 'GET',body:update ? JSON.stringify(update) : undefined});
    if (!current() || [401,403,404].includes(response.status)) return hidden;
    if (response.status === 409) return {status:'changed'};
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!current()) return hidden;
    const rows: SessionHealth[] = review || update ? [data] : data.items;
    return {status:'ready',items:new Map(rows.map(row => [row.session_id,row]))};
  } catch { return {status:'failed'}; }
  finally { window.clearTimeout(timeout); }
}

export const submitOutcome = (controller: AbortController, id: string, update: OutcomeUpdate) =>
  request(controller, path(id), undefined, update);

// One read for a visible page. Session review also supplies its loaded
// transcript, so a newly arriving answer cannot be accepted sight unseen.
export function useHealth(ids: string[], review?: Message[]) {
  const stats = useComponentEnabled('contextstats');
  const approvals = useComponentEnabled('contextapproval');
  const [attempt,setAttempt] = useState(0);
  const key = JSON.stringify([ids,stats,approvals,attempt]);
  const url = review ? path(ids[0]) : '/api/v1/sessions/health?' +
    new URLSearchParams(ids.map((id): [string,string] => ['id',id]));
  const [result,setResult] = useState<{key:string; review?: Message[]; value:Result}>();
  useEffect(() => {
    let pending: AbortController | undefined;
    function clear() {
      pending?.abort();
      pending = undefined;
      setResult(undefined);
    }
    function load() {
      clear();
      if (document.hidden || (!review && url.endsWith('?'))) return;
      const controller = new AbortController();
      pending = controller;
      void request(controller,url,review).then(value => {
        if (controller === pending) setResult({key,review,value});
      });
    }
    function restored(event: PageTransitionEvent) { if (event.persisted) load(); }
    load();
    window.addEventListener('pagehide',clear);
    window.addEventListener('pageshow',restored);
    window.addEventListener('storage',load);
    document.addEventListener('visibilitychange',load);
    return () => {
      pending?.abort();
      pending = undefined;
      window.removeEventListener('pagehide',clear);
      window.removeEventListener('pageshow',restored);
      window.removeEventListener('storage',load);
      document.removeEventListener('visibilitychange',load);
    };
  }, [key,review,url]);
  const view = result?.key === key && result.review === review ? result.value : loading;
  const refresh = useCallback(() => setAttempt(value => value+1),[]);
  return {...view,refresh};
}
