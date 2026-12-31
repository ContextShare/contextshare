import type { TaskItem } from '@/lib/task-types';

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
