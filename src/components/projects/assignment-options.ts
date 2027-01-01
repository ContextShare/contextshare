import { projectNameKey } from '@/lib/project-identity';
import type { TaskItem, TaskProjectRef } from '@/lib/task-types';

type DeviceProject = { maintenance_device_id?: string | null };

/** The task endpoint replaces every project link and echoes the full set, in any order. */
export function taskProjectAssignment(taskId: string, projectIds: readonly string[], primaryId: string | null) {
  return {
    url: '/api/v1/tasks/' + encodeURIComponent(taskId) + '/projects',
    body: { project_ids: projectIds, primary_project_id: primaryId },
    confirm(result: { success?: unknown; project_ids?: unknown; error?: unknown }) {
      const ids = result?.project_ids;
      const expected = new Set(projectIds);
      if (result?.success !== true || result.error || !Array.isArray(ids) || ids.length !== projectIds.length ||
          !ids.every(id => expected.delete(id))) {
        throw new Error('The server did not confirm the selected projects.');
      }
    },
  };
}

export function unassignedTasks(tasks: TaskItem[]) {
  // A multi-project task can legitimately have no single primary project.
  return tasks.filter(task => task.project_ids.length === 0);
}

export function taskAcceptsProject(task: Pick<TaskItem, 'maintenance_project_ids'>, project: DeviceProject & {id:string; archived?:boolean}) {
  return !project.archived && (!project.maintenance_device_id || !!task.maintenance_project_ids?.includes(project.id));
}

export function sessionAcceptsProject(session: {device_id: string | null; maintenance_project_id:string|null}, project: DeviceProject & {id:string}) {
  return !project.maintenance_device_id || (project.maintenance_device_id === session.device_id &&
    project.id === session.maintenance_project_id);
}

export function projectScope(project: DeviceProject) {
  return project.maintenance_device_id ? project.maintenance_device_id + ' · Local only · All local drives' : null;
}

type NamedProject = TaskProjectRef | (DeviceProject & {id:string; name:string; key:string});
// Board rows share one immutable catalog per response. Group by name once,
// before filtering out incompatible options or paginating the assignments.
const namesByCatalog = new WeakMap<readonly NamedProject[], ReadonlyMap<string,string>>();
const choicesByCatalog = new WeakMap<readonly NamedProject[], ReadonlyMap<string,string>>();
export function projectLabels(projects: readonly NamedProject[], mode: 'compact'|'choice' = 'compact') {
  const cache=mode==='choice' ? choicesByCatalog : namesByCatalog;
  const cached=cache.get(projects);
  if (cached) return cached;
  const counts=new Map<string,number>();
  const options=projects.map(project=>{
    const name='display_name' in project ? project.display_name : project.name;
    const device=mode==='choice' ? projectScope(project) : project.maintenance_device_id;
    const detail=device || ('canonical_key' in project ? project.canonical_key : project.key) || project.id;
    const group=projectNameKey(name);
    const choice=group+'\0'+projectNameKey(detail);
    for (const key of [group,choice]) counts.set(key,(counts.get(key) ?? 0)+1);
    return {project,name,group,choice,detail};
  });
  // Reserve even names that look like generated labels. Allocate suffixes
  // in ID order so changing the catalog sort never swaps two labels.
  const names=new Map(options.map(({project,name})=>[project.id,name]));
  const reserved=new Set(options.map(({group})=>group));
  options.sort((a,b)=>a.project.id.localeCompare(b.project.id,'en'));
  for (const {project,name,group,choice,detail} of options) {
    const suffix=mode==='compact' && counts.get(group)===1 ? '' : ' · '+detail;
    const identity=counts.get(choice)===1 ? '' : ' · '+project.id;
    const status='archived' in project && project.archived ? ' · Archived' : '';
    if (!suffix && !identity && !status) continue;
    const base=name+suffix+identity+status;
    let label=base;
    for (let i=2;reserved.has(projectNameKey(label));i++) label=base+' ('+i+')';
    reserved.add(projectNameKey(label));
    names.set(project.id,label);
  }
  cache.set(projects,names);
  return names;
}
