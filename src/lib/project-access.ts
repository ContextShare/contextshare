import { NextRequest, NextResponse } from 'next/server';
import type { ZodType } from 'zod';
import { and, eq, exists, or, SQL } from 'drizzle-orm';
import { db } from './db';
import { projects, sessions } from './schema';
import { verifyScopedToken } from './middleware';
import { routeFailure } from './route-error';
import type { ResolvedScopedToken } from './scoped-token';
import { visibleSessionsFilter } from './session-access';
import type { UiActor, UiAuthError } from './ui-auth';

/**
 * Who may see and change projects.
 *
 * Web UI (mirrors topics): admins see every project; other users see projects
 * they own or that contain at least one session visible to them, and inside a
 * project only those sessions. Members can create projects, edit their own projects and
 * workspaces, and review conflicts on their projects or accessible sessions.
 *
 * Agents and plugins: a global-scope scoped token. Reads need `read_all` or
 * `manage_projects`; every write needs `manage_projects`. Never the admin
 * token, never a web session.
 */

export function visibleProjectsFilter(actor: UiActor): SQL | undefined {
  if (actor.isAdmin) return undefined;
  const sessionVisible = visibleSessionsFilter(actor);
  return or(
    eq(projects.ownerUserId, actor.userId),
    exists(db.select({ one: sessions.id }).from(sessions).where(and(eq(sessions.projectId, projects.id), sessionVisible))),
  );
}

export async function authorizeProject(actor: UiActor, projectId: string, consequence: string): Promise<UiAuthError | null> {
  const [row] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!row) return { error: `${consequence}: web UI authorization / project lookup - project not found`, code: 'NOT_FOUND', status: 404 };
  if (actor.isAdmin) return null;
  const filter = visibleProjectsFilter(actor)!;
  const [visible] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), filter)).limit(1);
  if (visible) return null;
  return { error: `${consequence}: web UI authorization / project visibility check - this project is not owned by you and has none of your sessions`, code: 'FORBIDDEN', status: 403 };
}

export async function authorizeProjectWrite(actor: UiActor, id: string, consequence: string): Promise<UiAuthError | null> {
  if (actor.isAdmin) return null;
  const [row] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id,id), eq(projects.ownerUserId,actor.userId))).limit(1);
  return row ? null : { status: 403, code: 'FORBIDDEN', error: `${consequence}: project authorization - only the owner can change this project` };
}

export type ProjectTokenResult = { token: ResolvedScopedToken; actor: string } | { response: NextResponse };

/** Gate a /api/v1/manager/projects* route on a global scoped token. */
export async function requireProjectToken(request: NextRequest, consequence: string, access: 'read' | 'write'): Promise<ProjectTokenResult> {
  const auth = await verifyScopedToken(request);
  if ('error' in auth) return { response: NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status }) };
  const token = auth.token;
  if (token.scope !== 'global') {
    return { response: NextResponse.json({ error: `${consequence}: scoped token permissions / scope check - projects need a global-scope token (this one is ${token.scope}-scoped)`, code: 'FORBIDDEN' }, { status: 403 }) };
  }
  const allowed = access === 'write' ? token.permissions.manage_projects : token.permissions.manage_projects || token.permissions.read_all;
  if (!allowed) {
    const need = access === 'write' ? 'manage_projects' : 'read_all or manage_projects';
    return { response: NextResponse.json({ error: `${consequence}: scoped token permissions / ${need} check - token lacks ${need}`, code: 'FORBIDDEN' }, { status: 403 }) };
  }
  return { token, actor: `scoped:${token.id}` };
}

export function validationError(consequence: string, moduleProcess: string, details: unknown) {
  return NextResponse.json({ error: `${consequence}: ${moduleProcess} - invalid request body`, code: 'VALIDATION_ERROR', details }, { status: 400 });
}

type ProjectAction = {
  consequence: string;
  area: string;
  operation: string;
  cause: string;
  onError?: (error: unknown) => NextResponse | undefined;
};

/** Some reads (pending merges) need write authority. Never infer it from the HTTP method. */
export async function projectRequest(
  request: NextRequest, access: 'read' | 'write', action: ProjectAction,
  handle: (actor: string) => Promise<NextResponse>,
) {
  const { consequence, area, operation, cause } = action;
  try {
    const gate = await requireProjectToken(request, consequence, access);
    if ('response' in gate) return gate.response;
    return await handle(gate.actor);
  } catch (error) {
    return action.onError?.(error) ?? routeFailure(error, consequence, `${area} / ${operation}`, 'internal error occurred', cause);
  }
}

export function projectWrite<T>(
  request: NextRequest, action: ProjectAction & { validation?: string }, schema: ZodType<T>,
  handle: (body: T, actor: string) => Promise<NextResponse>,
) {
  return projectRequest(request, 'write', action, async actor => {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(action.consequence,
      `${action.area} / ${action.validation ?? 'request'} validation`, parsed.error.errors);
    return handle(parsed.data, actor);
  });
}
