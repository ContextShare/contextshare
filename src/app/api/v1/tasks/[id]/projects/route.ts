import { authorizeTaskReferences } from '@/lib/board-access';
import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/ui-auth';
import { taskJson } from '@/lib/task-route';
import { setTaskProjects } from '@/lib/task-store';
import { setTaskProjectsSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** Replace a task's repo-tag projects and its primary project. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  return taskJson(request, {
    access: { edit: params.id }, consequence: 'Unable to set task projects', taskError: 'reference',
    operation: 'set task projects', cause: 'project link write failed',
  }, setTaskProjectsSchema, async ({ auth, consequence, human }, body) => {
    const refError = await authorizeTaskReferences(auth.actor, body, consequence);
    if (refError) return authErrorResponse(refError);
    const projectIds = await setTaskProjects(params.id, body.project_ids, body.primary_project_id ?? null,
      human, new Date(), body.only_if_unassigned);
    return NextResponse.json({ success: true, project_ids: projectIds });
  });
}
