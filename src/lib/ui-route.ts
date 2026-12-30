import type { NextRequest, NextResponse } from 'next/server';
import { routeFailure } from './route-error';
import { authenticateUi, authErrorResponse, type UiActor, type UiAuthError, type UiAuthResult } from './ui-auth';

type Decision = UiAuthError | null;
type Access = 'signed-in' | ((actor: UiActor, consequence: string) => Decision | Promise<Decision>);
export type UiAction = {
  access: Access;
  consequence: string;
  moduleProcess: string;
  cause: string;
  logCause?: string;
  onError?: (error: unknown) => NextResponse | undefined;
};
export type CustomAction = Pick<UiAction, 'access' | 'consequence'> & { failure: (error: unknown) => NextResponse };
type UiAuth = Extract<UiAuthResult, { success: true }>;
export type UiHandler = (auth: UiAuth) => Promise<NextResponse>;

/** Keep the original method and URL for CSRF and recovery checks. Authorize
 * path resources before reading input. Body references still need their own checks. */
export async function uiRequest(request: NextRequest, action: UiAction | CustomAction, handle: UiHandler) {
  const { access, consequence } = action;
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    if (access !== 'signed-in') {
      const denied = await access(auth.actor, consequence);
      if (denied) return authErrorResponse(denied);
    }
    return await handle(auth);
  } catch (error) {
    if ('failure' in action) return action.failure(error);
    const { moduleProcess, cause, logCause } = action;
    return action.onError?.(error) ?? routeFailure(error, consequence, moduleProcess, cause, logCause);
  }
}

export function uiEndpoint(action: UiAction | CustomAction, handle: (auth: UiAuth, request: NextRequest) => Promise<NextResponse>) {
  return (request: NextRequest) => uiRequest(request, action, auth => handle(auth, request));
}

export type ResourceAction = Omit<UiAction, 'access'> | Omit<CustomAction, 'access'>;
export type ResourceHandler<P> = (params: P, request: NextRequest, auth: UiAuth) => Promise<NextResponse>;
type Authorize = (actor: UiActor, id: string, consequence: string) => Decision | Promise<Decision>;

// Resolve access for each request's own path, inside the UI authentication boundary.
export function resourceEndpoint<P extends { id: string } = { id: string }>(
  { authorize, ...action }: ResourceAction & { authorize: Authorize }, handle: ResourceHandler<P>,
) {
  return (request: NextRequest, { params }: { params: P }) => uiRequest(request, {
    ...action, access: (actor, consequence) => authorize(actor, params.id, consequence),
  }, auth => handle(params, request, auth));
}
