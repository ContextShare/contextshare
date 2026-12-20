import { useEffect, useState } from 'react';
import { Modal } from '@/components/modal';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { ForestTask } from '@/lib/stats-forest';
import type { BindingCandidate } from '@/lib/stats-binding';
import { control, count, field, link, quiet } from '../display';

type Preview = {title:string; direct:boolean; candidates:BindingCandidate[]; more:boolean};
const actionName = (s:BindingCandidate) => s.action==='claim' ? 'Claim as mine' :
  s.action==='restore' ? 'Restore session' : s.source_id ? 'Move session' : 'Link session';

function Recording({item}: {item:BindingCandidate}) {
  return <div className="space-y-1 [overflow-wrap:anywhere]">
    <a target="_blank" rel="noreferrer" href={'/dashboard?session='+encodeURIComponent(item.id)} className={link}>{item.title}</a>
    <p className={quiet+' text-xs'}>{[item.provider,count(item.messages)+' messages',item.unowned ? 'Unowned' : 'Yours',
      item.archived && 'Archived',item.exact && 'Matching source key'].filter(Boolean).join(' · ')}</p>
    <code className="block text-xs">{item.id}</code>
    {item.source_id ? <p>Current task · <a className="underline" target="_blank" rel="noreferrer"
      href={'/tasks/'+encodeURIComponent(item.source_id)}>{item.source_title} ({item.source_id})</a></p> : <p>No current task</p>}
  </div>;
}

export function BindingDialog({task,close,refresh}:{task:ForestTask; close:()=>void; refresh:()=>void}) {
  const [preview,setPreview] = useState<Preview>();
  const [term,setTerm] = useState('');
  const [request,setRequest] = useState({query:''});
  const [selected,select] = useState<BindingCandidate>();
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const [result,setResult] = useState('');
  const url = '/api/v1/stats/forest/'+encodeURIComponent(task.id)+'/bindings';
  useEffect(()=>{
    const controller = new AbortController();
    setError('');
    setPreview(undefined);
    fetch(url,{method:'POST',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
      body:JSON.stringify({action:'preview',...request}),signal:controller.signal})
      .then(r=>{if(!r.ok) throw new Error(); return r.json();})
      .then(data=>{if (!controller.signal.aborted) setPreview(data);})
      .catch(()=>{if(!controller.signal.aborted) setError('Unable to review sessions. Refresh the forest and check your admin access.');});
    return ()=>controller.abort();
  },[url,request]);

  async function apply(item: BindingCandidate) {
    setSaving(true);
    try {
      const response = await fetch(url,{method:'POST',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({action:item.action,session_id:item.id,source_id:item.source_id,revision:item.revision,confirmed:true})});
      if (!response.ok || !(await response.json()).success) throw new Error();
      const needsClaim = item.action==='move' && item.unowned;
      setResult(needsClaim ? 'Session linked. It is still unowned. Claim it below only if this is your recording.'
        : 'Session updated. It now counts in personal Stats. Recorded rounds and task ownership are unchanged.');
      select(undefined);
      setTerm('');
      setRequest({query:''});
      refresh();
    } catch {
      setError('Could not verify this change. The recording or your access may have changed. Reload before trying again.');
      select(undefined);
    } finally { setSaving(false); }
  }

  return <Modal title="Review task sessions" onClose={()=>{if(!saving) close();}}>
    <div className="space-y-4 p-5 text-sm [overflow-wrap:anywhere]">
      <div><strong>{preview?.title ?? task.title}</strong><code className={'block text-xs '+quiet}>{task.id}</code></div>
      {result && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{result}</p>}
      {error ? <div role="alert">{error} <button className={control+' px-3'} onClick={()=>setRequest({...request})}>Reload</button></div>
      : !preview ? <p role="status">Loading sessions…</p>
      : selected ? <>
        <Recording item={selected} />
        {selected.mirror && <p className="font-medium">This session was consolidated as a mirror. Check for the original before continuing.</p>}
        <p>{selected.action==='claim' ? 'Confirm this is your recording. Your account will own it and it will count in personal Stats. Leave duplicate mirrors unclaimed.'
          : selected.action==='restore' ? 'This will return the recording to your active sessions and personal Stats.'
          : (selected.source_id ? 'This removes the session from its current task. ' : '')+
            'It will be linked to “'+preview.title+'”. Its ownership stays the same.'}</p>
        <div className="flex flex-wrap gap-2">
          <button className={control+' px-3'} disabled={saving} onClick={()=>select(undefined)}>Cancel</button>
          <button className="rounded-lg bg-sky-800 px-3 py-2 text-white" disabled={saving} onClick={()=>apply(selected)}>
            {saving ? 'Saving…' : 'Confirm · '+actionName(selected)}
          </button>
        </div>
      </> : <>
        {!preview.direct && <p>Compare the current task before moving a session. A session can belong to only one task.</p>}
        {preview.direct && !result && <p>Open the recording to verify it. Claim only your own work. Leave duplicate mirrors and shared recordings as they are.</p>}
        {(!preview.direct || preview.more || request.query) && <form className="flex gap-2" onSubmit={e=>{
          e.preventDefault(); setRequest({query:term.trim()});
        }}>
          <input type="search" aria-label="Session title or ID" placeholder="Session title or ID" value={term}
            onChange={e=>setTerm(e.target.value)} maxLength={180} className={field+' flex-1'} />
          <button className={control+' px-3'}>Search</button>
        </form>}
        {preview.more && <p>Showing 50 results. Narrow your search by title or ID.</p>}
        {!preview.candidates.length && !result && <p>{preview.direct ? 'No eligible recordings here. Check ownership in the task’s Sessions section.'
          : 'No matching recording. Search another title or sync the original thread from its device. Planning tasks can stay empty.'}</p>}
        <ul className="space-y-2">{preview.candidates.map(item=><li key={item.id} className="space-y-2 rounded-lg border p-3 dark:border-slate-700">
          <Recording item={item} />
          {item.mirror && <p className={quiet}>Consolidated mirror · Prefer the original recording.</p>}
          {item.action ? <button className={control+' px-3'} onClick={()=>{select(item);setResult('');}}>{actionName(item)}</button>
            : <p className={quiet}>{item.reason}</p>}
        </li>)}</ul>
        <div className="flex items-center justify-between gap-2">
          <a href={'/tasks/'+encodeURIComponent(task.id)+'#sessions'} className={link} target="_blank" rel="noreferrer">Open task sessions</a>
          <button className={control+' px-3'} onClick={close}>{result ? 'Done' : 'Keep as is'}</button>
        </div>
      </>}
    </div>
  </Modal>;
}
