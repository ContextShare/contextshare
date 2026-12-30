import { NextRequest, NextResponse } from 'next/server';
import { desc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/schema';
import { projectRequest, projectWrite } from '@/lib/project-access';
import { ensureProjectSchema } from '@/lib/project-validations';
import { ProjectMatchConflict, ensureProject, projectJson, projectWorkspacesFor, workspaceJson } from '@/lib/project-store';

export const dynamic = 'force-dynamic';

/** List projects with their workspaces (global scoped token, read_all or manage_projects). */
export async function GET(request: NextRequest) {
  return projectRequest(request, 'read', {
    consequence: 'Unable to list projects', area: 'project manager API', operation: 'list projects',
    cause: 'project or workspace query failed',
  }, async () => {
    const rows = await db.select().from(projects).orderBy(desc(projects.updatedAt)).limit(500);
    const workspaces = await projectWorkspacesFor(rows.map((r) => r.id));
    return NextResponse.json({
      projects: rows.map((row) => ({ ...projectJson(row), workspaces: workspaces.filter((w) => w.projectId === row.id).map(workspaceJson) })),
    });
  });
}

/**
 * Find or create a project by canonical identity (idempotent), adding new
 * remotes and aliases, and optionally register the caller's workspace.
 * Needs manage_projects.
 */
export async function POST(request: NextRequest) {
  return projectWrite(request, {
    consequence: 'Unable to register project', area: 'project manager API', operation: 'ensure project',
    cause: 'project, alias or workspace write failed',
    onError: error => error instanceof ProjectMatchConflict ? NextResponse.json({
      error: 'Project registration failed. The checkout is ambiguous or outside its saved project definition.',
      code: 'PROJECT_DEFINITION_CONFLICT',
    }, { status: 409 }) : undefined,
  }, ensureProjectSchema, async (body, actor) => {
    const ws = body.workspace;
    const result = await ensureProject({
      canonicalKey: body.canonical_key, displayName: body.display_name, description: body.description,
      remotes: body.git_remotes, aliases: body.aliases,
      workspace: ws && {
        deviceId: ws.device_id, deviceLabel: ws.device_label, deviceKind: ws.device_kind, directory: ws.directory,
        defaultBranch: ws.default_branch, seenAt: ws.seen_at ? new Date(ws.seen_at) : new Date(), device: ws.device_id,
      },
    }, actor);
    const out = result.workspace;
    const workspace = out ? { ...workspaceJson(out.workspace), created: out.created, changed: out.changed } : null;
    return NextResponse.json({
      project: projectJson(result.project),
      created: result.created,
      remotes_added: result.remotesAdded,
      aliases_added: result.aliasesAdded,
      alias_conflicts: result.aliasConflicts,
      workspace,
    }, { status: result.created ? 201 : 200 });
  });
}
