'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { BulkTable } from '@cdk/bulk-table';
import { button, control, link, panel, quiet } from '@cdk/styles';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { BoardView, TaskItem, TaskProjectRef } from '@/lib/task-types';
import { projectScope, taskAcceptsProject, unassignedTasks } from './assignment-options';

type Snapshot = Pick<BoardView, 'tasks' | 'projects'> & {current: () => boolean};
type Notice = {message: string; error: boolean};
const changed = 'Your sign-in changed. Refresh before reviewing more tasks.';
const label = (project: TaskProjectRef) => project.display_name + ' · ' + (projectScope(project) ?? project.canonical_key);

export function UnassignedTasks({readOnly}: {readOnly: boolean}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [refresh, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [query, search] = useState('');
  const [target, choose] = useState('');
  const [failed, fail] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    const current = () => {
      const now = uiAuthHeaders();
      return !controller.signal.aborted && now.Authorization === headers.Authorization &&
        now['X-PCP-CSRF'] === headers['X-PCP-CSRF'];
    };
    const check = () => {
      if (current()) return;
      controller.abort();
      setSnapshot(undefined);
      setBusy(false);
      setNotice(undefined);
      choose('');
      fail(changed);
    };
    window.addEventListener('focus',check);
    window.addEventListener('storage',check);
    fetch('/api/v1/tasks', {headers, cache:'no-store', redirect:'error', signal:controller.signal})
      .then(async response => {
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!current()) { fail(changed); return; }
        if (!response.ok || !Array.isArray(data.tasks) || !Array.isArray(data.projects)) throw new Error();
        setSnapshot({tasks:unassignedTasks(data.tasks), projects:data.projects, current});
      }).catch(() => {
        if (!controller.signal.aborted) fail('Unable to review tasks. The board request failed. Check your connection and refresh.');
      });
    return () => {
      controller.abort();
      window.removeEventListener('focus',check);
      window.removeEventListener('storage',check);
    };
  }, [refresh]);

  function reset(result?: Notice) {
    setNotice(result);
    setSnapshot(undefined);
    fail('');
    choose('');
    reload(n => n+1);
  }

  const term = query.trim().toLowerCase();
  const matches = snapshot?.tasks.filter(row =>
    [row.title,row.id,row.topic_title,row.maintenance_device_id].some(value => value?.toLowerCase().includes(term))) ?? [];
  const localProjects = new Set(matches.flatMap(task => task.maintenance_project_ids ?? []));
  const destinations = snapshot?.projects.filter(project => !project.archived && (!project.maintenance_device_id ||
    localProjects.has(project.id))) ?? [];
  const project = destinations.find(p => p.id === target);

  async function assign(rows: readonly TaskItem[], signal: AbortSignal) {
    if (!snapshot || !project || readOnly || busy || !rows.every(task => taskAcceptsProject(task,project))) return;
    setBusy(true);
    setNotice(undefined);
    let saved = 0;
    let skipped = 0;
    let error = '';
    try {
      for (const task of rows) {
        if (signal.aborted) return;
        if (!snapshot.current()) { error = changed; break; }
        const response = await fetch('/api/v1/tasks/'+encodeURIComponent(task.id)+'/projects', {
          method:'PATCH', cache:'no-store', redirect:'error', signal,
          headers:{...uiAuthHeaders(), 'Content-Type':'application/json'},
          body:JSON.stringify({project_ids:[project.id], primary_project_id:project.id, only_if_unassigned:true}),
        });
        if (!snapshot.current()) { error = changed; break; }
        if (response.status === 409 || response.status === 404) { skipped++; continue; }
        const result = await response.json();
        if (!response.ok) { error = result.error || 'Unable to save the project. Refresh the task list.'; break; }
        if (!result.success || result.project_ids?.length !== 1 || result.project_ids[0] !== project.id) throw new Error();
        saved++;
      }
    } catch {
      error = 'Could not verify the last assignment. Review the refreshed tasks before retrying.';
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        const message = saved+' assigned.'+(skipped ? ' '+skipped+' changed or unavailable. Review the remaining tasks.' : '');
        reset({message:error ? message+' '+error : message,error:!!error || !!skipped});
      }
    }
  }

  return <section aria-label="Unassigned tasks" className={panel+' space-y-3 p-3 text-sm'}>
    <p className={quiet}>These tasks have no linked project on the board. Select tasks to assign a primary project.
      Their sessions keep their current projects.</p>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" aria-label="Search unassigned tasks" placeholder="Find a task, category or device"
        value={query} disabled={busy} onChange={e => { search(e.target.value); choose(''); }} className={control+' flex-1 basis-52'} />
      <button type="button" className={button} disabled={busy} onClick={() => reset()}>
        <RotateCw aria-hidden size={15}/> Refresh
      </button>
    </div>
    {failed ? <p role="alert">{failed}</p> : !snapshot ? <p role="status">Loading unassigned tasks…</p> :
      !snapshot.tasks.length ? <p role="status">No unassigned tasks.</p> : <>
        {!readOnly && <label className="flex flex-wrap items-center gap-2">Primary project
          <select className={control+' flex-1 basis-52'} value={target} disabled={busy} onChange={e=>choose(e.target.value)}>
            <option value="">Choose a project</option>
            {destinations.map(p => <option key={p.id} value={p.id}>{label(p)}</option>)}
          </select>
        </label>}
        <BulkTable key={term} label="Unassigned tasks" rows={matches} rowId={row=>row.id}
          rowLabel={row=>row.title} busy={busy} selectable={()=>!readOnly}
          operations={readOnly ? [] : [{
            id:'assign:'+target, label:'Assign project', eligible:row=>!!project && taskAcceptsProject(row,project),
            review:rows => project && <>
              <p>Set <strong>{label(project)}</strong> as the primary project for these tasks?</p>
              <ul className="max-h-48 space-y-1 overflow-y-auto text-xs" tabIndex={0} aria-label="Tasks to assign">
                {rows.map(task=><li key={task.id}>{task.title} <span className={quiet}>({task.id})</span></li>)}
              </ul>
            </>, run:assign,
          }]}
          className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]"
          columns={[
            {key:'task',header:'Task',className:'p-2'},
            {key:'category',header:'Category',className:'hidden w-1/4 p-2 md:table-cell'},
            {key:'sessions',header:'Sessions',className:'w-24 p-2 text-right sm:w-36'},
          ]}
          renderCells={row => <>
            <th scope="row" className="p-2 font-normal">
              <Link className={link} href={'/tasks/'+encodeURIComponent(row.id)}>{row.title}</Link>
              {row.completed && <span className={quiet+' ml-2 text-xs'}>Completed</span>}
              <span className={quiet+' block text-xs'}>{row.id}</span>
              <span className={quiet+' block text-xs md:hidden'}>{row.topic_title}</span>
            </th>
            <td className="hidden p-2 text-xs md:table-cell">{row.topic_title || 'None'}</td>
            <td className="p-2 text-right text-xs tabular-nums">
              {row.session_count}<span className={quiet+' block'}>{row.maintenance_device_id}</span>
            </td>
          </>} />
      </>}
  </section>;
}
