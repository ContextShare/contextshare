'use client';

import Link from 'next/link';
import { ContextHelp } from '@/components/context-help';
import { AssignmentToolbar, useAssignmentReview } from './assignment-review';
import { BulkTable } from '@cdk/bulk-table';
import { control, link, panel, quiet } from '@cdk/styles';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { BoardView, TaskItem, TaskProjectRef } from '@/lib/task-types';
import { projectScope, taskAcceptsProject, unassignedTasks } from './assignment-options';

type Snapshot = Pick<BoardView, 'tasks' | 'projects'>;
const source = {
  endpoint: '/api/v1/tasks',
  changed: 'Your sign-in changed. Refresh before reviewing more tasks.',
  failed: 'Unable to review tasks. The board request failed. Check your connection and refresh.',
  async read(response: Response): Promise<Snapshot> {
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.tasks) || !Array.isArray(data.projects)) throw new Error();
    return { tasks: unassignedTasks(data.tasks), projects: data.projects };
  },
};
const label = (project: TaskProjectRef) => project.display_name + ' · ' + (projectScope(project) ?? project.canonical_key);

export function UnassignedTasks({readOnly}: {readOnly: boolean}) {
  const { snapshot, busy, assign, target, choose, term, toolbar } = useAssignmentReview<Snapshot>(source);
  const matches = snapshot?.tasks.filter(row =>
    [row.title,row.id,row.topic_title,row.maintenance_device_id].some(value => value?.toLowerCase().includes(term))) ?? [];
  const localProjects = new Set(matches.flatMap(task => task.maintenance_project_ids ?? []));
  const destinations = snapshot?.projects.filter(project => !project.archived && (!project.maintenance_device_id ||
    localProjects.has(project.id))) ?? [];
  const project = destinations.find(p => p.id === target);

  function assignTasks(rows: readonly TaskItem[], signal: AbortSignal) {
    return assign(rows, signal, {
      kind: 'tasks', batchSize: 1,
      valid: !readOnly && !!project && rows.every(task => taskAcceptsProject(task, project)),
      async save([task]) {
        const response = await fetch('/api/v1/tasks/'+encodeURIComponent(task.id)+'/projects', {
          method: 'PATCH', cache: 'no-store', redirect: 'error', signal,
          headers: {...uiAuthHeaders(), 'Content-Type':'application/json'},
          body: JSON.stringify({project_ids:[target], primary_project_id:target, only_if_unassigned:true}),
        });
        if (response.status === 409 || response.status === 404) return { assigned: [], skipped: [task.id] };
        const result = await response.json();
        if (!response.ok) return typeof result.error === 'string' && result.error || 'Unable to save the project. Refresh the task list.';
        if (!result.success || !Array.isArray(result.project_ids) || result.project_ids.length !== 1 ||
            result.project_ids[0] !== target) throw new Error();
        return { assigned: [task.id], skipped: [] };
      },
    });
  }

  return <section aria-label="Unassigned tasks" className={panel+' space-y-3 p-3 text-sm'}>
    <AssignmentToolbar toolbar={toolbar} kind="tasks" total={snapshot?.tasks.length} placeholder="Find a task, category or device">
      <ContextHelp label="Unassigned tasks" help="These tasks have no linked project on the board. Assigning a primary project leaves each session’s project unchanged." />
    </AssignmentToolbar>
    {!!snapshot?.tasks.length && <>
        {!readOnly && <label className="flex flex-wrap items-center gap-2">Primary project
          <select className={control+' min-w-0 flex-1 basis-52'} value={target} disabled={busy} onChange={e=>choose(e.target.value)}>
            <option value="">Choose a project</option>
            {destinations.map(p => <option key={p.id} value={p.id}>{label(p)}</option>)}
          </select>
        </label>}
        <BulkTable key={term} storageKey="pcp_unassigned_tasks_columns" label="Unassigned tasks" rows={matches} rowId={row=>row.id}
          rowLabel={row=>row.title} busy={busy} selectable={()=>!readOnly}
          operations={readOnly ? [] : [{
            id:'assign:'+target, label:'Assign project', eligible:row=>!!project && taskAcceptsProject(row,project),
            review:rows => project && <>
              <p>Set <strong>{label(project)}</strong> as the primary project for these tasks? Their sessions keep their current projects.</p>
              <ul className="max-h-48 space-y-1 overflow-y-auto text-xs" tabIndex={0} aria-label="Tasks to assign">
                {rows.map(task=><li key={task.id}>{task.title} <span className={quiet}>({task.id})</span></li>)}
              </ul>
            </>, run:assignTasks,
          }]}
          className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]"
          columns={[
            {key:'task',header:'Task',min:160,className:'p-2'},
            {key:'category',header:'Category',min:108,className:'hidden w-1/4 p-2 md:table-cell'},
            {key:'sessions',header:'Sessions',min:96,className:'w-24 p-2 text-right sm:w-36 lg:pr-4'},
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
