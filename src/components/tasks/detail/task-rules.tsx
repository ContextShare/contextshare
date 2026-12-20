'use client';

import { useEffect, useState } from 'react';
import { csrfCookie, uiAuthHeaders } from '@/lib/client-auth';
import type { RuleCatalog, RuleResolution } from '@/lib/rules/library-contract';
import { control } from '@cdk/styles';

export function TaskRules({taskId}:{taskId:string}) {
  const [data,setData] = useState<RuleCatalog>();
  const [selected,select] = useState('');
  const [result,setResult] = useState<RuleResolution>();
  const [failed,setFailed] = useState(false);
  const [retry,reload] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    const csrf = csrfCookie();
    const current = () => !controller.signal.aborted && csrf && csrf === csrfCookie();
    const path = '/api/v1/rules/library';
    async function read<T>(suffix:string, selection?:object):Promise<T> {
      const response = await fetch(path+suffix,{
        signal:controller.signal, cache:'no-store',redirect:'error',headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
        method:selection?'POST':'GET',body:JSON.stringify(selection),
      });
      if (!response.ok || !current()) throw Error();
      return response.json();
    }
    async function load() {
      setFailed(false); setResult(undefined); setData(undefined);
      const catalog = await read<RuleCatalog>('?task_id='+encodeURIComponent(taskId));
      if (!current() || catalog.taskId!==taskId) return;
      const projects = catalog.projects.filter(p=>p.boundBy);
      const projectId = projects.find(p=>p.id===selected)?.id ?? projects[0]?.id;
      setData({...catalog,projects,selected:projectId??null});
      if (!projectId) return;
      const rules = await read<RuleResolution>('',{projectId,taskId,paths:null});
      if (current() && rules.taskId===taskId && projectId===rules.projectId) setResult(rules);
    }
    void load().catch(()=>{if(current())setFailed(true);});
    return ()=>controller.abort();
  },[taskId,selected,retry]);
  const rows = result?.rules.filter(r=>r.active && !['inactive','miss'].includes(r.match)) ?? [];
  return <>
    {data && data.projects.length>1 && <select aria-label="Rules project" className={control}
      value={data.selected??''} onChange={e=>{setResult(undefined); select(e.target.value);}}>
      {data.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>}
    {failed ? <p>Rules unavailable. <button className="underline" type="button" onClick={()=>reload(v=>v+1)}>Retry</button></p>
      : data && !data.selected ? <p>No rules project is linked to this task or its parents.</p>
      : !result ? <p role="status">Loading rules…</p>
      : <>
        <p>{data?.projects.find(p=>p.id===result.projectId)?.name} · {data?.delivery?'Delivery enabled':'Preview only'}</p>
        {result.issues.length>0 && <p>Review the rules before use. The combined prompt is unavailable.</p>}
        {!rows.length && <p>No published rules for this task.</p>}
        {rows.map(({active:r,match})=>r && <details key={r.id} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-950">
          <summary className="cursor-pointer">{r.title} · v{r.revision}
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              {r.source?.path ?? (r.taskId===taskId?'This task':r.taskId?'Parent task':r.kind==='shared'?'Shared':'Project')}
              {match==='unresolved'?' · Requires file paths':''}
            </span>
          </summary>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap text-xs">{r.text}</pre>
        </details>)}
      </>}
    <a className="inline-block text-primary-700 underline dark:text-primary-300" href={'/rules?task_id='+encodeURIComponent(taskId)}>Open full rules preview</a>
  </>;
}
