'use client';

import { useMemo } from 'react';
import { useVisibleRead } from '@cdk/visible-read';
import { browserSession, uiAuthHeaders } from '@/lib/client-auth';
import { textDigest } from '@/lib/browser-digest';
import { useComponentEnabled } from '@/lib/use-component-settings';
import type { OutcomeUpdate, SessionHealth } from '@/lib/session-health/contract';
import type { Message } from '../dashboard/types';

type Status = 'loading' | 'ready' | 'changed' | 'hidden' | 'failed';
type Result = {status: Status; items?: Map<string,SessionHealth>};
const loading: Result = {status:'loading'};
const hidden: Result = {status:'hidden'};
const path = (id: string) => '/api/v1/sessions/' + encodeURIComponent(id) + '/health';

function reviewDigest(messages: Message[]) {
  // Use exactly the order and keys of syncSnapshotHash. The API returns
  // a decision revision only for the transcript the owner has loaded.
  const text = JSON.stringify(messages.map(({role,content,ordinal}) => ({role,content,ordinal})));
  return textDigest(text);
}

async function request(signal: AbortSignal, url: string, reader: ReturnType<typeof browserSession>,
  review?: Message[], update?: OutcomeUpdate): Promise<Result> {
  const current = () => !signal.aborted && !document.hidden && reader?.personal && reader.current();
  if (!current()) return hidden;
  try {
    const headers = uiAuthHeaders();
    if (review) headers['X-PCP-Review-Digest'] = await reviewDigest(review);
    if (update) headers['Content-Type'] = 'application/json';
    if (!current()) return hidden;
    const response = await fetch(url, {cache:'no-store',redirect:'error',signal,headers,
      method:update ? 'PUT' : 'GET',body:update ? JSON.stringify(update) : undefined});
    if (!current() || [401,403,404].includes(response.status)) return hidden;
    if (response.status === 409) return {status:'changed'};
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!current()) return hidden;
    const rows: SessionHealth[] = review || update ? [data] : data.items;
    return {status:'ready',items:new Map(rows.map(row => [row.session_id,row]))};
  } catch { return {status:'failed'}; }
}

export async function submitOutcome(controller: AbortController, id: string, update: OutcomeUpdate) {
  const timer = window.setTimeout(() => controller.abort(), 20_000);
  try { return await request(controller.signal, path(id), browserSession(), undefined, update); }
  finally { window.clearTimeout(timer); }
}

// One read for a visible page. Session review also supplies its loaded
// transcript, so a newly arriving answer cannot be accepted sight unseen.
export function useHealth(ids: string[], review?: Message[]) {
  const stats = useComponentEnabled('contextstats');
  const approvals = useComponentEnabled('contextapproval');
  const url = review ? path(ids[0]) : '/api/v1/sessions/health?' +
    new URLSearchParams(ids.map((id): [string,string] => ['id',id]));
  // The review's array identity changes with a new transcript. Never copy its contents into the key.
  const scope = useMemo(() => ({url, stats, approvals, reviewing: !!review}), [url, stats, approvals, review]);
  const {data, failed, refresh} = useVisibleRead(ids.length ? scope : null, async signal => {
    const reader = browserSession();
    const data = await request(signal, url, reader, review);
    return {data, current: () => data.status === 'hidden' || !!reader?.current()};
  }, {timeoutMs: 20_000});
  const view: Result = data ?? (failed ? {status:'failed'} : loading);
  return {...view, refresh};
}
