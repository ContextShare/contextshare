import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { authorizeProject, authorizeProjectWrite, validationError } from '@/lib/project-access';
import { projectDefinitionSchema, updateProjectSchema } from '@/lib/project-validations';
import { DefinitionError, replaceDefinition } from '@/lib/project-definition';
import { boundedText } from '@/lib/bounded-body';
import { ensureProject, projectJson } from '@/lib/project-store';
import { projectDetailFor } from '@/lib/project-views';
import { applyProjectFields } from '@/lib/sync-store';
import { readClock } from '@/lib/sync-policy';
import { logError } from '@/lib/logging';

export const dynamic = 'force-dynamic';

/** Atomically replace the editable definition reviewed on the project page. */
export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to save the project';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeProjectWrite(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const input = await boundedText(request, 1024 * 1024).then(JSON.parse).catch(() => null);
    const parsed = projectDefinitionSchema.safeParse(input);
    if (!parsed.success) return validationError(consequence,'project definition editor',parsed.error.errors);
    const result = await replaceDefinition(auth.actor,params.id,parsed.data);
    return NextResponse.json({success:true, ...result}, {headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    if (error instanceof DefinitionError) return NextResponse.json({error:error.message,code:error.code}, {status:error.status});
    logError({consequence, moduleProcess:'project definition editor', cause:'reviewed update failed', error});
    return NextResponse.json({error:'Unable to save the project. The definition editor could not verify the update. Reload to check for changes.',code:'INTERNAL_ERROR'}, {status:500});
  }
}

/** Project detail: remotes, aliases, workspaces per machine, visible sessions, open conflicts (admin). */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to load project';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeProject(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const detail = await projectDetailFor(auth.actor, params.id);
    if (!detail) return NextResponse.json({ error: `${consequence}: project administration / project lookup - project not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json(detail);
  } catch (error) {
    logError({ consequence, moduleProcess: 'project administration / project detail', cause: 'project, workspace or session query failed', error });
    return NextResponse.json({ error: `${consequence}: project administration / project detail - internal error occurred`, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

/**
 * Edit a project (admin). Name and description go through the sync conflict
 * policy as a write from device `web` that has seen the current value, so a
 * human edit never silently drops a concurrent plugin edit. Remotes and
 * aliases are only ever added.
 */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to update project';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeProjectWrite(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const parsed = updateProjectSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(consequence, 'project administration / request validation', parsed.error.errors);
    const [row] = await db.select().from(projects).where(eq(projects.id, params.id)).limit(1);
    if (!row) return NextResponse.json({ error: `${consequence}: project administration / project lookup - project not found`, code: 'NOT_FOUND' }, { status: 404 });
    const body = parsed.data;
    if (row.maintenanceDeviceId && (body.add_git_remotes?.length || body.add_aliases?.length))
      return NextResponse.json({error:'This local maintenance project cannot have Git remotes or aliases.',code:'DEVICE_LOCAL_PROJECT'},{status:409});
    const actor = `human:${auth.actor.userId}`;
    const now = new Date();
    let fields = null;
    if (body.display_name !== undefined || body.description !== undefined) {
      const base: Record<string, Date> = {};
      for (const f of ['display_name', 'description']) {
        const c = readClock(row.syncClockJson, f);
        if (c) base[f] = new Date(c.at);
      }
      const outcome = await applyProjectFields(row.id, { display_name: body.display_name, description: body.description }, { at: now, device: 'web', base }, actor, now);
      if (!outcome.ok) return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
      fields = outcome;
    }
    let extended = null;
    if (body.add_git_remotes?.length || body.add_aliases?.length) {
      const result = await ensureProject({ restrictToOwner: auth.actor.isAdmin ? undefined : auth.actor.userId, canonicalKey: row.canonicalKey, remotes: body.add_git_remotes, aliases: body.add_aliases }, actor, now);
      extended = { remotes_added: result.remotesAdded, aliases_added: result.aliasesAdded, alias_conflicts: auth.actor.isAdmin ? result.aliasConflicts : [] };
    }
    const [fresh] = await db.select().from(projects).where(eq(projects.id, row.id)).limit(1);
    return NextResponse.json({ project: projectJson(fresh), fields, extended });
  } catch (error) {
    logError({ consequence, moduleProcess: 'project administration / update project', cause: 'project write failed', error });
    return NextResponse.json({ error: `${consequence}: project administration / update project - internal error occurred`, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}
