'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { HistoryConflictError, HistoryPopup } from '@cdk/history';
import { button, control, primary, quiet } from '@cdk/styles';
import { useTaskHistoryHeaders } from './use-task-history-headers';
import { taskRevisionSchema } from '@/lib/task-validations';
import {
  changedTaskFields, taskRevisionKeys, type TaskRevision, type TaskRevisionFields, type TaskRevisionPage,
} from '@/lib/task-revision-fields';
import { fromDateInputValue, toDateInputValue } from './format';

type Review = TaskRevision & Pick<TaskRevisionPage,'revision'|'current'|'read_only'> & {latest:boolean};
type Props = {taskId:string; updatedAt:string; disabled:boolean; onSaved:()=>Promise<void>};
const labels = {title:'Title',description:'Description',priority:'Priority',expected_turns:'Expected turns',due_at:'Due date (UTC)',completed:'Status'};
const actions = {'task.created':'Created','task.updated':'Edited','task.reverted':'Restored'};
const field = 'flex min-w-0 flex-col gap-1 text-sm font-medium';
const warning = 'text-sm text-amber-800 dark:text-amber-200';

function value(text:TaskRevisionFields[keyof TaskRevisionFields]) {
  if (typeof text === 'boolean') return text ? 'Completed' : 'Open';
  return text ?? 'None';
}

function Preview({current,target,changesOnly=false}:{
  current:TaskRevisionFields;target:TaskRevisionFields;changesOnly?:boolean;
}) {
  const changes = changedTaskFields(current,target);
  const keys = changesOnly ? changes : taskRevisionKeys;
  if (!keys.length) return <p className={quiet}>These fields match the current task.</p>;
  return <dl className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
    {keys.map(key=><div key={key}>
      <dt className="font-semibold">{labels[key]}</dt>
      {changes.includes(key) && <dd className={'whitespace-pre-wrap '+quiet}>Current · {value(current[key])}</dd>}
      <dd className="whitespace-pre-wrap">{changes.includes(key) && <strong>{changesOnly ? 'New' : 'Saved'} · </strong>}{value(target[key])}</dd>
    </div>)}
  </dl>;
}

function TaskVersionEditor({item,close,save,refresh}:{
  item:Review;
  close:()=>void;
  save:(revision:string,draft:TaskRevisionFields)=>Promise<boolean>;
  refresh:()=>Promise<TaskRevisionPage>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  const [draft,setDraft] = useState(item.saved);
  const [review,setReview] = useState<Pick<TaskRevisionPage,'revision'|'current'>>(item);
  const [busy,setBusy] = useState(false);
  const [stale,setStale] = useState(false);
  const [error,setError] = useState('');
  const valid = taskRevisionSchema.safeParse(draft).success && changedTaskFields(review.current,draft).length>0;
  useEffect(()=>{
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    return ()=>{
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  },[]);

  async function submit() {
    if (busy || !valid || stale) return;
    setBusy(true);
    setError('');
    try {
      if (!await save(review.revision,draft)) setStale(true);
    } catch {
      setError('Task history could not confirm the save. Check your access and reload the latest task before retrying.');
    } finally { setBusy(false); }
  }

  async function updateReview() {
    setBusy(true);
    setError('');
    try {
      const {current,revision,read_only} = await refresh();
      if (read_only) throw Error();
      setReview({current,revision});
      setStale(false);
    } catch {
      setError('Could not refresh task history. Check your access and connection.');
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} aria-labelledby={label}
    className="m-auto max-h-[90dvh] w-[calc(100%-1rem)] max-w-2xl space-y-4 overflow-y-auto rounded-xl bg-white p-4 text-sm text-slate-950 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-50"
    onKeyDown={event=>event.stopPropagation()}
    onCancel={event=>{event.preventDefault(); if (!busy) close();}}>
    <h2 id={label} className="text-lg font-semibold">Edit task version</h2>
    <p className={quiet}>Based on <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time> · {item.actor}</p>
    <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
      <label className={field+' sm:col-span-2'}>Title
        <input className={control} value={draft.title} required maxLength={200}
          onChange={e=>setDraft({...draft,title:e.target.value})}/>
      </label>
      {(!draft.title || draft.title!==draft.title.trim() || draft.title.length>200) &&
        <p role="alert" className={warning}>Use 1 to 200 characters without leading or trailing spaces.</p>}
      <label className={field+' sm:col-span-2'}>Description
        <textarea className={control+' py-2 font-normal'} rows={5} value={draft.description ?? ''}
          onChange={e=>setDraft({...draft,description:e.target.value||null})}/>
      </label>
      {(draft.description?.length ?? 0)>4000 && <p role="alert" className={warning}>Shorten the description to 4,000 characters.</p>}
      <label className={field}>Priority
        <select className={control} value={draft.priority ?? ''}
          onChange={e=>setDraft({...draft,priority:e.target.value==='' ? null : Number(e.target.value)})}>
          <option value="">None</option><option value="0">0 · Highest</option><option value="1">1</option>
          <option value="2">2</option><option value="3">3 · Lowest</option>
        </select>
      </label>
      <label className={field}>Expected turns
        <input className={control} type="number" min={0} max={100000} step={1} value={draft.expected_turns ?? ''}
          onChange={e=>setDraft({...draft,expected_turns:e.target.value==='' ? null : Number(e.target.value)})}/>
      </label>
      <label className={field}>Due date (UTC)
        <input className={control} type="date" value={toDateInputValue(draft.due_at)}
          onChange={e=>setDraft({...draft,due_at:e.target.value ? fromDateInputValue(e.target.value) : null})}/>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={draft.completed} onChange={e=>setDraft({...draft,completed:e.target.checked})}/>
        Completed
      </label>
    </fieldset>
    <section aria-label="Review task changes" className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
      <h3 className="font-semibold">Review changes</h3>
      <Preview current={review.current} target={draft} changesOnly/>
      <p className={quiet}>Saving creates a new version. Task placement, ownership and links stay unchanged.</p>
    </section>
    {stale && <p role="alert" className={warning}>The task changed after review. Your draft is still here. Review the latest changes before saving again.</p>}
    {error && <p role="alert" className={warning}>{error}</p>}
    <div className="flex flex-wrap gap-2">
      {stale ? <button type="button" className={primary} disabled={busy} onClick={()=>void updateReview()}>Review latest task</button> :
        <button type="button" className={primary} disabled={busy || !valid} onClick={()=>void submit()}>
          Save new task version
        </button>}
      <button type="button" className={button} disabled={busy} onClick={close}>Cancel</button>
    </div>
  </dialog>;
}

export function TaskVersionHistory({taskId,updatedAt,disabled,onSaved}:Props) {
  const [editor,setEditor] = useState<Review>();
  const headers = useTaskHistoryHeaders();
  const endpoint = '/api/v1/tasks/'+encodeURIComponent(taskId)+'/versions';
  async function read(before:string|null,signal?:AbortSignal):Promise<TaskRevisionPage> {
    const query = new URLSearchParams({field:'task'});
    if (before) query.set('before',before);
    const response = await fetch(endpoint+'?'+query,{headers:headers(),cache:'no-store',redirect:'error',signal});
    if (!response.ok) throw Error();
    const data:TaskRevisionPage = await response.json();
    headers();
    return data;
  }
  async function save(item:Review,expected_revision:string,draft?:TaskRevisionFields) {
    if (disabled || item.read_only) throw Error();
    const response = await fetch(endpoint,{method:'POST',cache:'no-store',redirect:'error',
      headers:{...headers(),'Content-Type':'application/json'},
      body:JSON.stringify({confirm:true,version_id:item.id,expected_revision,draft}),
    });
    headers();
    if (response.status===409) return false;
    if (!response.ok || !(await response.json()).success) throw Error();
    setEditor(undefined);
    await onSaved();
    return true;
  }
  return <>
    <HistoryPopup<Review> dateTime={item=>item.created_at} title="Task version history" historyKey={taskId+'/'+updatedAt}
      disabled={disabled || !!editor} getId={item=>item.id} isCurrent={item=>item.latest}
      loadPage={async (before,signal)=>{
        const {items,current,revision,next,read_only} = await read(before,signal);
        return {items:items.map((item,i)=>({...item,current,revision,read_only,
          latest:!before && !i && !changedTaskFields(current,item.saved).length})),next};
      }}
      summary={item=><>
        {actions[item.action]} · <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
        <span className={'ml-2 text-xs '+quiet}>{item.actor}</span>
      </>}
      preview={item=><>
        <Preview current={item.current} target={item.saved}/>
        {!taskRevisionSchema.safeParse(item.saved).success &&
          <p className={warning}>Edit this version to fit the current task field limits before saving.</p>}
      </>}
      canEdit={item=>!item.read_only}
      onEdit={item=>{headers(); setEditor(item);}} editLabel={()=>'Edit task version'}
      canRestore={item=>!item.read_only && !!changedTaskFields(item.current,item.saved).length && taskRevisionSchema.safeParse(item.saved).success}
      restoreLabel={()=>'Restore task version'}
      confirmRestore="Apply the saved task fields as a new version? All versions, project links, ownership and placement will be kept."
      onRestore={async item=>{
        if (!await save(item,item.revision)) {
          throw new HistoryConflictError('The task changed while you were reviewing it. Reopen history to see the latest version.');
        }
      }}
    />
    {editor && <TaskVersionEditor item={editor} close={()=>setEditor(undefined)} refresh={()=>read(null)}
      save={(revision,draft)=>save(editor,revision,draft)} />}
  </>;
}
