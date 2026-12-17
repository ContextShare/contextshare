'use client';

import { useEffect, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';

type Change = { id:string; actor:string; created_at:string; previous:string|null; saved:string|null };
type Page = { changes:Change[]; next:string|null };
type Props = {
  taskId:string;
  stored?:string;
  disabled?:boolean;
  onRestore?:(text:string)=>void;
};
const action = 'min-h-9 rounded-md px-2 font-medium text-primary-700 hover:underline disabled:opacity-40 dark:text-primary-300';

function Changes({ taskId, stored, disabled, onRestore }:Props) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  const before = cursors[cursors.length-1];
  useEffect(()=>{
    const controller = new AbortController();
    const query = new URLSearchParams({field:'description'});
    if (before) query.set('before',before);
    setPage(undefined);
    setError('');
    void fetch('/api/v1/tasks/'+encodeURIComponent(taskId)+'/versions?'+query, {
      headers:uiAuthHeaders(), cache:'no-store', redirect:'error', signal:controller.signal,
    }).then(async response=>{
      if (!response.ok) throw Error();
      const data:Page = await response.json();
      if (!controller.signal.aborted) setPage(data);
    }).catch(()=>{
      if (!controller.signal.aborted) setError('History unavailable. Check access and reopen to retry.');
    });
    return ()=>controller.abort();
  },[taskId,before]);

  if (error) return <p role="alert">{error}</p>;
  if (!page) return <p role="status">Loading changes…</p>;
  if (!page.changes.length) return <p>No description edits recorded.</p>;
  return <>
    {page.changes.map(change=><details key={change.id} className="border-t border-slate-200 dark:border-slate-800">
      <summary className="cursor-pointer py-2.5">
        <time dateTime={change.created_at}>{new Date(change.created_at).toLocaleString()}</time>
        <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">{change.actor}</span>
      </summary>
      {([['Before',change.previous ?? ''],['After',change.saved ?? '']] as const).map(([label,text])=>
        <div key={label} className="mb-3">
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
            <strong>{label}</strong>
            {onRestore && stored!==text && text.length<=4000 && <button type="button" className={action}
              disabled={disabled} onClick={()=>onRestore(text)}>Restore this description</button>}
          </div>
          <pre tabIndex={0} className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-2 font-sans [overflow-wrap:anywhere] dark:bg-slate-800">{text || 'No description.'}</pre>
        </div>)}
    </details>)}
    <div className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-200 text-xs dark:border-slate-800">
      <button type="button" className={action} disabled={!before} onClick={()=>setCursors(cursors.slice(0,-1))}>Previous</button>
      <span aria-live="polite">Page {cursors.length+1}</span>
      <button type="button" className={action} disabled={!page.next} onClick={()=>page.next && setCursors([...cursors,page.next])}>Next</button>
    </div>
  </>;
}

export function TaskDescriptionHistory(props:Props) {
  const [open,setOpen] = useState(false);
  return <details className="min-w-0 rounded-lg border border-slate-200 px-3 pb-1 text-sm [overflow-wrap:anywhere] dark:border-slate-800"
    onToggle={event=>{ if (event.target===event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary className="cursor-pointer py-2.5 font-medium">Task description history</summary>
    {open && <Changes key={props.taskId} {...props}/>}
  </details>;
}
