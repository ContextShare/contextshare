'use client';

import { useCallback } from 'react';
import { VersionHistory } from '@cdk/history';
import { useTaskHistoryHeaders } from './use-task-history-headers';

type Change = { id:string; actor:string; created_at:string; previous:string|null; saved:string|null };
type Page = { changes:Change[]; next:string|null; read_only?:boolean };
type Snapshot = { id:string; actor:string; created_at:string; text:string; before:boolean; current:boolean; readOnly:boolean };
type Props = {
  taskId:string;
  stored?:string;
  disabled?:boolean;
  onEdit?:(text:string)=>void;
  onRestore?:(text:string)=>Promise<void>;
};

// Each change stores both sides. Show adjoining versions once, and preserve
// the original description even when it predates the first captured edit.
export function descriptionSnapshots(page:Page, first:boolean, stored?:string) {
  const items:Snapshot[] = [];
  const readOnly = !!page.read_only;
  page.changes.forEach(({id,actor,created_at,saved,previous},index) => {
    const text = saved ?? '';
    const current = first && index === 0 && (stored === undefined || text === stored);
    items.push({id,actor,created_at,text,current,before:false,readOnly});
    const older = page.changes[index+1];
    if (older ? older.saved !== previous : !page.next) {
      items.push({id:id+'-before',actor,created_at,text:previous ?? '',current:false,before:true,readOnly});
    }
  });
  return {items,next:page.next};
}

export function TaskDescriptionHistory({taskId,stored,disabled,onEdit,onRestore}:Props) {
  const headers = useTaskHistoryHeaders();
  const loadPage = useCallback(async (before:string|null,signal:AbortSignal) => {
    const query = new URLSearchParams({field:'description'});
    if (before) query.set('before',before);
    const response = await fetch('/api/v1/tasks/'+encodeURIComponent(taskId)+'/versions?'+query, {
      headers:headers(), cache:'no-store', redirect:'error', signal,
    });
    if (!response.ok) throw Error();
    const page = await response.json();
    headers();
    return descriptionSnapshots(page,!before,stored);
  },[taskId,stored,headers]);

  return <VersionHistory<Snapshot> title="Task description history" historyKey={taskId}
    loadPage={loadPage} getId={item=>item.id} isCurrent={item=>item.current}
    empty="No description edits recorded." disabled={disabled}
    summary={item=><>
      {item.before && 'Before '}
      <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
      <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">{item.actor}</span>
    </>}
    preview={item=><pre tabIndex={0} className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-2 font-sans [overflow-wrap:anywhere] dark:bg-slate-800">
      {item.text || 'No description.'}
    </pre>}
    onEdit={onEdit && (item=>{headers(); onEdit(item.text);})}
    canEdit={item=>!item.readOnly}
    editLabel={()=>'Edit this description'}
    onRestore={onRestore && (item=>{headers(); return onRestore(item.text);})}
    canRestore={item=>!item.readOnly && stored!==item.text && item.text.length<=4000}
    restoreLabel={()=>'Restore this description'}
    confirmRestore="Restore just this description? This creates a new history entry. The current text stays in history."
  />;
}
