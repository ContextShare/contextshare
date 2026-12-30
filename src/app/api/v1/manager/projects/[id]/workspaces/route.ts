import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/schema';
import { projectWrite } from '@/lib/project-access';
import { workspaceSchema } from '@/lib/project-validations';
import { ProjectMatchConflict, upsertWorkspace, workspaceJson } from '@/lib/project-store';

export const dynamic = 'force-dynamic';

/** Register or refresh the caller's checkout of a project (manage_projects). */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to register workspace';
  return projectWrite(request, {
    consequence, area: 'project manager API', operation: 'register workspace',
    cause: 'workspace write failed', validation: 'workspace',
    onError: error => error instanceof ProjectMatchConflict ? NextResponse.json({
      error: 'Workspace registration failed. Add this checkout to the saved project definition first.',
      code: 'PROJECT_DEFINITION_CONFLICT',
    }, { status: 409 }) : undefined,
  }, workspaceSchema, async (ws, actor) => {
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, params.id)).limit(1);
    if (!project) return NextResponse.json({ error: `${consequence}: project manager API / project lookup - project not found`, code: 'NOT_FOUND' }, { status: 404 });
    const out = await upsertWorkspace(project.id, {
      deviceId: ws.device_id, deviceLabel: ws.device_label, deviceKind: ws.device_kind, directory: ws.directory,
      defaultBranch: ws.default_branch, seenAt: ws.seen_at ? new Date(ws.seen_at) : new Date(), device: ws.device_id,
    }, actor);
    return NextResponse.json({ workspace: workspaceJson(out.workspace), created: out.created, changed: out.changed }, { status: out.created ? 201 : 200 });
  });
}
