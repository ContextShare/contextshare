'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { BulkTable } from '@cdk/bulk-table';
import { button, control, link, panel, quiet } from '@cdk/styles';
import { uiAuthHeaders } from '@/lib/client-auth';
import { projectScope, sessionAcceptsProject } from './assignment-options';

type Project = { id:string; name:string; key:string; maintenance_device_id?:string|null };
type Session = {
  id:string;
  title:string;
  task_id:string | null;
  device_id:string | null;
  maintenance_project_id:string | null;
  agent:string | null;
  project_id:string | null;
  reason:string;
  candidates:string[];
  blocked:string | null;
  revision:string;
};
type Snapshot = { projects:Project[]; sessions:Session[]; current:() => boolean };
type Notice = { error:boolean; message:string };
const endpoint = '/api/v1/projects/assignments';
const batchSize = 500;

function readable(reason:string) {
  return reason.replaceAll('_',' ').replace(/^./, ch => ch.toUpperCase());
}

function projectLabel(project:Project) {
  return project.name + ' · ' + (projectScope(project) ?? project.key);
}

export function ProjectAssignments({readOnly}: {readOnly:boolean}) {
  const [busy, setBusy] = useState(false);
  const [version, refresh] = useState(0);
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice>();
  const [query, search] = useState('');
  const [filter, setFilter] = useState('all');
  const [target, choose] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    const current = () => {
      const next = uiAuthHeaders();
      return headers.Authorization === next.Authorization && headers['X-PCP-CSRF'] === next['X-PCP-CSRF'];
    };
    const check = () => {
      if (current()) return;
      controller.abort();
      setData(undefined);
      setNotice(undefined);
      setBusy(false);
      setError('Your sign-in changed. Refresh to review sessions for the current account.');
    };
    window.addEventListener('focus',check);
    window.addEventListener('storage',check);
    fetch(endpoint,{headers,cache:'no-store',redirect:'error',signal:controller.signal})
      .then(async response => {
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!current()) return check();
        if (!response.ok) { setError(result.error || 'Could not load unassigned sessions.'); return; }
        if (!Array.isArray(result.projects) || !Array.isArray(result.sessions)) throw new Error();
        setData({projects:result.projects,sessions:result.sessions,current});
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Could not load unassigned sessions. Check your connection and refresh.');
      });
    return () => {
      controller.abort();
      window.removeEventListener('focus',check);
      window.removeEventListener('storage',check);
    };
  },[version]);

  function reload(result?:Notice) {
    setNotice(result);
    setError('');
    setData(undefined);
    choose('');
    refresh(v=>v+1);
  }

  const projects = new Map(data?.projects.map(project=>[project.id,project]));
  const compatible = (row:Session, id:string | null) => {
    const project = id && projects.get(id);
    return project && sessionAcceptsProject(row, project) ? project : undefined;
  };
  const suggestion = (row:Session) => compatible(row,row.project_id);
  const available = (row:Session) => !readOnly && row.blocked === null && !!row.revision;
  const suggested = (row:Session) => available(row) && !!suggestion(row);
  const destination = (row:Session, useSuggestion:boolean) => useSuggestion ? suggestion(row) : compatible(row,target);
  const candidates = (row:Session) => row.candidates.map(id=>compatible(row,id)).filter((p):p is Project=>!!p);
  const term = query.trim().toLowerCase();
  const matches = data?.sessions.filter(row => {
    if (filter === 'suggested' && !suggested(row)) return false;
    if (filter === 'review' && suggested(row)) return false;
    if (!term) return true;
    return [row.title,row.id,row.task_id,row.agent,row.device_id,readable(row.reason),row.blocked,
      suggestion(row)?.name, ...candidates(row).map(projectLabel)]
      .some(text => text?.toLowerCase().includes(term));
  });

  function review(rows:readonly Session[], useSuggestion:boolean) {
    return <>
      <p>Check each destination. Project prompts and task board grouping will follow these assignments.
        Access grants refresh on the next context request.</p>
      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs" tabIndex={0} aria-label="Assignments to confirm">
        {rows.map(row => <li key={row.id}>
          {row.title || row.id} <span className={quiet}>({row.id})</span> → <strong>{projectLabel(destination(row,useSuggestion)!)}</strong>
        </li>)}
      </ul>
      {rows.length > batchSize && <p className={quiet}>Changes are saved in batches of up to {batchSize} sessions.</p>}
    </>;
  }

  async function assign(rows:readonly Session[], useSuggestion:boolean, signal:AbortSignal) {
    if (!data || busy || !rows.every(row => available(row) && destination(row,useSuggestion))) return;
    setBusy(true);
    setNotice(undefined);
    let assigned = 0;
    let skipped = 0;
    let problem = '';
    try {
      for (let i=0; i<rows.length; i+=batchSize) {
        if (signal.aborted) return;
        if (!data.current()) { problem='Your sign-in changed. Review the current sessions before trying again.'; break; }
        const assignments = rows.slice(i,i+batchSize).map(row=>({
          id:row.id, revision:row.revision, project_id:destination(row,useSuggestion)!.id,
        }));
        const response = await fetch(endpoint,{
          method:'POST', headers:{...uiAuthHeaders(),'Content-Type':'application/json'},
          cache:'no-store', redirect:'error', signal,
          body:JSON.stringify({suggested:useSuggestion,assignments}),
        });
        const result = await response.json();
        if (signal.aborted) return;
        if (!data.current()) { problem='Your sign-in changed. Refresh to check the result.'; break; }
        if (!response.ok) { problem=result.error || 'Could not save this batch.'; break; }
        // An incomplete or duplicated result must never look like a successful batch.
        if (!Array.isArray(result.assigned) || !Array.isArray(result.skipped)) throw new Error();
        const pending = new Set(assignments.map(item=>item.id));
        for (const id of [...result.assigned,...result.skipped]) if (!pending.delete(id)) throw new Error();
        if (pending.size) throw new Error();
        assigned += result.assigned.length;
        skipped += result.skipped.length;
      }
    } catch {
      problem='Could not verify the last batch. Review the refreshed sessions before retrying.';
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        const summary = assigned+' assigned'+(skipped ? ', '+skipped+' skipped. Review the remaining sessions.' : '.');
        reload({error:!!problem || !!skipped, message:problem ? (assigned || skipped ? summary+' ' : '')+problem : summary});
      }
    }
  }

  const localProjects = new Set(matches?.filter(available).map(row=>row.maintenance_project_id));
  return <section aria-label="Unassigned sessions" className={panel+' space-y-3 p-3 text-sm'}>
    <p className={quiet}>Review suggested projects or choose a project for several sessions.</p>
    {notice && <p role={notice.error?'alert':'status'}>{notice.message}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" className={control+' flex-1 basis-52'} aria-label="Search unassigned sessions"
        placeholder="Find a session, device or project" value={query} disabled={busy} onChange={e=>{search(e.target.value);choose('');}} />
      <select className={control} aria-label="Filter unassigned sessions" value={filter} disabled={busy} onChange={e=>{setFilter(e.target.value);choose('');}}>
        <option value="all">All unassigned</option>
        <option value="suggested">Suggested</option>
        <option value="review">Needs review</option>
      </select>
      <button type="button" className={button} disabled={busy} onClick={()=>reload()}>
        <RotateCw aria-hidden size={15}/> Refresh
      </button>
    </div>
    {error ? <p role="alert">{error}</p> : !data || !matches ? <p role="status">Loading unassigned sessions…</p>
      : !data.sessions.length ? <p role="status">No unassigned sessions.</p> : <>
        {!readOnly && <label className="flex flex-wrap items-center gap-2">Manual destination
          <select className={control+' flex-1 basis-52'} value={target} disabled={busy} onChange={e=>choose(e.target.value)}>
            <option value="">Choose a project</option>
            {data.projects.filter(p=>!p.maintenance_device_id || localProjects.has(p.id))
              .map(project=><option key={project.id} value={project.id}>{projectLabel(project)}</option>)}
          </select>
        </label>}
        <BulkTable key={JSON.stringify([term,filter])} label="Unassigned sessions" rows={matches}
          rowId={row=>row.id} rowLabel={row=>row.title || row.id} selectable={available} busy={busy} pageSize={20}
          className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]"
          operations={[
            {id:'suggestions',label:'Apply suggestions',eligible:suggested,
              review:rows=>review(rows,true),run:(rows,signal)=>assign(rows,true,signal)},
            // Include the destination ID so changing it cancels a pending CDK review,
            // even when the two projects happen to have the same display name.
            {id:'manual:'+target,label:'Assign to chosen project',eligible:row=>!!destination(row,false),
              review:rows=>review(rows,false),run:(rows,signal)=>assign(rows,false,signal)},
          ]}
          columns={[
            {key:'session',header:'Session',className:'p-2'},
            {key:'device',header:'Instance',className:'hidden w-1/5 p-2 md:table-cell'},
            {key:'suggestion',header:'Project match',className:'p-2'},
          ]}
          renderCells={row=>{
            const project = suggestion(row);
            const alternatives = candidates(row).filter(p=>p.id!==project?.id);
            const device = [row.agent,row.device_id].filter(Boolean).join(' · ');
            return <>
              <th scope="row" className="p-2 text-left font-normal">
                <Link className={link} href={'/dashboard?session='+encodeURIComponent(row.id)}>{row.title || row.id}</Link>
                {row.task_id && <span className={quiet+' block text-xs'}>{row.task_id}</span>}
                <span className={quiet+' block text-xs md:hidden'}>{device}</span>
              </th>
              <td className="hidden p-2 text-xs md:table-cell">{device || 'Unknown'}</td>
              <td className="p-2">
                {project ? <Link className={link} href={'/projects/'+encodeURIComponent(project.id)}>{project.name}</Link>
                  : <span>Needs review</span>}
                <span className={quiet+' block text-xs'}>{readable(row.reason)}</span>
                {!!alternatives.length && <span className="block text-xs">Candidates include {alternatives.map(p=>p.name).join(', ')}</span>}
                {row.blocked !== null && <span className="block text-xs text-amber-800 dark:text-amber-300">Blocked · {readable(row.blocked)}</span>}
              </td>
            </>;
          }}
        />
      </>}
  </section>;
}
