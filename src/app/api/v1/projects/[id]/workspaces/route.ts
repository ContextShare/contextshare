import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/schema';
import { resourceEndpoint } from '@/lib/ui-route';
import { authorizeProjectWrite } from '@/lib/project-access';
import { validationError } from '@/lib/route-error';
import { workspaceInput, workspaceSchema } from '@/lib/project-validations';
import { ProjectMatchConflict, ProjectOwnerConflict, upsertWorkspace, workspaceJson } from '@/lib/project-store';

export const dynamic = 'force-dynamic';

const consequence = 'Unable to add workspace';

/** Add a workspace by hand (admin), e.g. a new remote Linux machine. */
export const POST = resourceEndpoint({
  consequence, authorize: authorizeProjectWrite,
  moduleProcess: 'project administration / add workspace', cause: 'internal error occurred', logCause: 'workspace write failed',
  onError: error => error instanceof ProjectMatchConflict || error instanceof ProjectOwnerConflict
    ? NextResponse.json({ error: 'The project changed. Reload before adding a workspace.', code: 'PROJECT_CHANGED' }, { status: 409 })
    : undefined,
}, async (params, request, auth) => {
  const parsed = workspaceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(consequence, 'project administration / workspace validation', parsed.error.errors);
  const [project] = await db.select({ id: projects.id, device: projects.maintenanceDeviceId })
    .from(projects).where(eq(projects.id, params.id)).limit(1);
  if (!project) return NextResponse.json({ error: `${consequence}: project administration / project lookup - project not found`, code: 'NOT_FOUND' }, { status: 404 });
  if (project.device) return NextResponse.json({
    error: 'This maintenance project covers every local drive on its registered device. Checkouts are unavailable.',
    code: 'DEVICE_LOCAL_PROJECT',
  }, { status: 409 });
  const out = await upsertWorkspace(project.id, workspaceInput(parsed.data, 'web'),
    `human:${auth.actor.userId}`, new Date(), auth.actor.isAdmin ? undefined : auth.actor.userId);
  return NextResponse.json({ workspace: workspaceJson(out.workspace), created: out.created }, { status: out.created ? 201 : 200 });
});
