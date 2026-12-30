import { NextRequest, NextResponse } from 'next/server';
import { uiRequest } from '@/lib/ui-route';
import { validationError } from '@/lib/route-error';
import { ensureProjectSchema, projectInput } from '@/lib/project-validations';
import { ProjectMatchConflict, ProjectOwnerConflict, ensureProject, projectJson } from '@/lib/project-store';
import { listProjectsFor } from '@/lib/project-views';

export const dynamic = 'force-dynamic';

/** Projects visible to the signed-in user, with session and workspace counts. */
export async function GET(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to list projects', access: 'signed-in',
    moduleProcess: 'project administration / list projects', cause: 'internal error occurred', logCause: 'project query failed',
  }, async auth => {
    return NextResponse.json(await listProjectsFor(auth.actor));
  });
}

/** Create (or find) a project by canonical identity. */
export async function POST(request: NextRequest) {
  const consequence = 'Unable to create project';
  return uiRequest(request, {
    consequence, access: 'signed-in',
    moduleProcess: 'project administration / create project', cause: 'internal error occurred', logCause: 'project write failed',
    onError: error => error instanceof ProjectOwnerConflict || error instanceof ProjectMatchConflict
      ? NextResponse.json({ error: `${consequence}: project registration - that identity is already in use`, code: 'CONFLICT' }, { status: 409 })
      : undefined,
  }, async auth => {
    const parsed = ensureProjectSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(consequence, 'project administration / request validation', parsed.error.errors);
    const result = await ensureProject({
      ...projectInput(parsed.data, 'web'),
      ownerUserId: auth.actor.kind === 'user' ? auth.actor.userId : null,
      restrictToOwner: auth.actor.isAdmin ? undefined : auth.actor.userId,
    }, `human:${auth.actor.userId}`);
    return NextResponse.json({ project: projectJson(result.project), created: result.created, alias_conflicts: auth.actor.isAdmin ? result.aliasConflicts : [] }, { status: result.created ? 201 : 200 });
  });
}
