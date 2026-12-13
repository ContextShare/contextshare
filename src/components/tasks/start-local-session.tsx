'use client';

import { useState, useEffect } from 'react';
import { Loader2, Play, AlertCircle } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { TaskItem } from '@/lib/task-types';

const local = 'http://127.0.0.1:17643';
const launched = 'pcp:task-launched';
type LocalCodex = { instanceId: string; deviceId: string | null };
let checking: Promise<LocalCodex | null> | undefined;
let lastCheck = 0;

// One probe per board, not one per row. Always probe again on a click.
export function detectCodex(force = false): Promise<LocalCodex | null> {
  if (checking && (!lastCheck || (!force && Date.now()-lastCheck<15000))) return checking;
  lastCheck=0;
  return checking = fetch(`${local}/detect`, {
    credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(4000),
  }).then(async response => {
    const data = await response.json();
    if (!response.ok || data.agent !== 'codex' || typeof data.instance_id !== 'string' || !data.instance_id) return null;
    return {instanceId: data.instance_id, deviceId: typeof data.device_id === 'string' ? data.device_id : null};
  }).catch(()=>null).finally(()=>{ lastCheck=Date.now(); });
}

export function useLaunchRefresh(refresh: () => void, id?: string) {
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    const update = (event: Event) => {
      const detail=(event as CustomEvent).detail;
      if (id && detail.id!==id) return;
      setNotice(detail.notice);
      refresh();
    };
    window.addEventListener(launched,update);
    return ()=>window.removeEventListener(launched,update);
  },[id,refresh]);
  return notice;
}

export function StartLocalSession({task,compact=false}:{task:TaskItem;compact?:boolean}) {
  const [ready,setReady] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  useEffect(()=>{
    if (task.can_launch) void detectCodex().then(result=>setReady(!!result));
  },[task.can_launch]);
  if (!task.can_launch) return null;

  async function launch() {
    const refresh = (notice:string) => window.dispatchEvent(new CustomEvent(launched,{detail:{id:task.id,notice}}));
    setBusy(true);setError('');
    try {
      const instance_id = (await detectCodex(true))?.instanceId;
      setReady(!!instance_id);
      if (!instance_id) {
        setError('Local Codex unavailable. Start the PCP launcher and allow local network access.');
        return;
      }
      const response = await fetch(`/api/v1/tasks/${encodeURIComponent(task.id)}/launch`, {
        method:'POST', headers:{...uiAuthHeaders(),'Content-Type':'application/json'},body:JSON.stringify({instance_id}),
        signal:AbortSignal.timeout(10000),
      });
      const grant = await response.json();
      if (!response.ok || !grant.ticket) {
        if (grant.code === 'TASK_ALREADY_ASSIGNED') refresh('Task already assigned.');
        else setError('Launch denied. Check your account and device sync.');
        return;
      }
      const result = await fetch(`${local}/launch`, {
        method:'POST',credentials:'omit',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ticket:grant.ticket}),signal:AbortSignal.timeout(60000),
      });
      const data = await result.json();
      if(data.code==='BUSY') { setError('Local launcher busy. Try again shortly.'); return; }
      if (!result.ok || data.task_id !== task.id || !data.session_id) throw Error();
      refresh(data.terminal ? '' : 'Session created. Open the thread in Codex; terminal unavailable.');
    } catch { refresh('Local launch not confirmed. Check the task before retrying.'); }
    finally { setBusy(false); }
  }
  const label = busy ? 'Starting Codex' : ready ? 'Start local Codex' : 'Start local session';
  return <span className="inline-flex shrink-0 items-center gap-1" onClick={e=>e.stopPropagation()}>
    <button type="button" disabled={busy} title={error || label} aria-label={`${label}: ${task.title}`} onClick={launch}
      className={`inline-flex min-h-6 items-center gap-1 rounded px-1 text-xs hover:bg-sky-100 disabled:opacity-60 dark:hover:bg-sky-950 ${error?'text-amber-600':ready?'text-emerald-600':'text-slate-500'}`}>
      {busy?<Loader2 className="animate-spin" size={15}/>:error?<AlertCircle size={15}/>:<Play size={15}/>}
      {!compact && label}
    </button>
    {error && <span role="alert" className="max-w-52 whitespace-normal text-xs text-amber-700 dark:text-amber-400">{error}</span>}
  </span>;
}
