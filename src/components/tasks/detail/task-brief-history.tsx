'use client';

import { useEffect, useState } from 'react';
import { HistoryConflictError, HistoryPopup, type HistoryPage } from '@cdk/history';
import { useTaskHistoryHeaders } from './use-task-history-headers';

type Brief = {goal:string; constraints:string; acceptance:string; sources:string[]};
type Publication = {revision:number; body:Brief};
type Version = Publication & {published_at:string};
type Page = HistoryPage<Version> & {revision:number;read_only?:boolean};
const changed = 'The published brief changed. Reopen history to review the latest version.';

function Preview({body}:{body:Brief}) {
  return <dl className="space-y-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
    <div><dt className="font-semibold">Goal</dt><dd>{body.goal}</dd></div>
    <div><dt className="font-semibold">Constraints</dt><dd>{body.constraints || 'None'}</dd></div>
    <div><dt className="font-semibold">Acceptance criteria</dt><dd>{body.acceptance || 'None'}</dd></div>
    <div><dt className="font-semibold">Available sources</dt><dd>{body.sources.length}</dd></div>
  </dl>;
}

/** Only mounted for a task's owner. Read older publications on demand. */
export function TaskBriefHistory({taskId,disabled}:{taskId:string;disabled:boolean}) {
  const headers=useTaskHistoryHeaders();
  const url='/api/v1/tasks/'+encodeURIComponent(taskId)+'/brief';
  const [latest,setLatest]=useState<Publication>();
  const [stale,setStale]=useState(false);
  const [readOnly,setReadOnly]=useState(false);
  const [saved,setSaved]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    async function read() {
      const response=await fetch(url,{headers:headers(),cache:'no-store',redirect:'error',signal});
      if (!response.ok) return;
      const current:Publication=await response.json();
      headers();
      if (!signal.aborted && current.revision>0 && current.body?.goal) setLatest(current);
    }
    void read().catch(()=>{if (!signal.aborted) setLatest(undefined);});
    return ()=>controller.abort();
  },[url,headers]);

  if (!latest) return null;
  const head=latest.revision;
  async function loadPage(before:string|null,signal:AbortSignal) {
    const query=new URLSearchParams({history:'1'});
    if (before) query.set('before',before);
    const response=await fetch(url+'?'+query,{headers:headers(),cache:'no-store',redirect:'error',signal});
    if (!response.ok) {
      if (!signal.aborted && [401,403,404].includes(response.status)) setLatest(undefined);
      throw Error();
    }
    const page:Page=await response.json();
    headers();
    if (signal.aborted) throw Error();
    setReadOnly(!!page.read_only);
    if (before && page.revision!==head) {
      setStale(true);
      throw new HistoryConflictError(changed);
    }
    if (!before) {
      const current=page.items[0];
      if (!current || current.revision!==page.revision) throw Error();
      setLatest(current);
      setStale(false);
      setSaved(false);
    }
    return page;
  }

  async function apply(item:Version) {
    if (disabled || readOnly || stale || item.revision>=head) throw new HistoryConflictError(changed);
    const response=await fetch(url,{method:'PUT',cache:'no-store',redirect:'error',
      headers:{...headers(),'Content-Type':'application/json'},
      body:JSON.stringify({...item.body,revision:head})});
    const data=await response.json();
    headers();
    if (response.status===409 || data.code==='BRIEF_SOURCE_INACCESSIBLE') {
      setStale(true);
      throw new HistoryConflictError(response.status===409 ? changed :
        'A source is no longer available. Reopen history to review the remaining sources.');
    }
    if (!response.ok || !(data.revision>head) || !data.body?.goal) {
      if ([401,403,404].includes(response.status)) setLatest(undefined);
      throw Error();
    }
    setLatest(data);
    setSaved(true);
  }

  return <section aria-label="Published task brief"
    className="flex min-w-0 items-end justify-between gap-2 border-t border-slate-200 pt-3 sm:col-span-3 dark:border-slate-700">
    <div className="min-w-0 space-y-1">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        Published brief · Version {head}
      </h2>
      <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{latest.body.goal}</p>
      {saved && <p role="status" className="text-xs text-emerald-800 dark:text-emerald-300">Brief saved as a new version.</p>}
    </div>
    <HistoryPopup<Version> title="Task brief history" historyKey={taskId} disabled={disabled}
      loadPage={loadPage} getId={item=>String(item.revision)} isCurrent={item=>item.revision===head}
      dateTime={item=>item.published_at} summary={item=>'Published brief · Version '+item.revision}
      preview={item=><Preview body={item.body} />} canRestore={item=>!readOnly && !stale && item.revision<head}
      onRestore={apply} restoreLabel={()=>'Apply this brief'}
      confirmRestore="Publish this brief and its available sources as a new version? All earlier versions will stay available." />
  </section>;
}
