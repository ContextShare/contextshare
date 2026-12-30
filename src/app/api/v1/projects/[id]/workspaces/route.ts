import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/schema';
import { uiRequest } from '@/lib/ui-route';
import { authorizeProjectWrite } from '@/lib/project-access';
import { validationError } from '@/lib/route-error';
import { workspaceInput, workspaceSchema } from '@/lib/project-validations';
import { upsertWorkspace, workspaceJson } from '@/lib/project-store';

export const dynamic = 'force-dynamic';

/** Add a workspace by hand (admin), e.g. a new remote Linux machine. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to add workspace';
  return uiRequest(request, {
    consequence, access: actor => authorizeProjectWrite(actor, params.id, consequence),
    moduleProcess: 'project administration / add workspace', cause: 'internal error occurred', logCause: 'workspace write failed',
  }, async auth => {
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
}
