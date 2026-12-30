import type { NextRequest, NextResponse } from 'next/server';
import { routeFailure } from './route-error';
import { authorizeSession } from './session-access';
import { authenticateUi, authErrorResponse, type UiAuthResult } from './ui-auth';

type Action = {
  consequence: string;
  access?: string;
  moduleProcess: string;
  cause: string;
  logCause?: string;
};

/** Authenticate the original browser request and gate the path session before
 * reading input. Additional resources still need their own authorization. */
export async function sessionRequest(
  request: NextRequest, id: string, action: Action,
  handle: (auth: Extract<UiAuthResult, { success: true }>) => Promise<NextResponse>,
) {
  const { consequence, access = consequence, moduleProcess, cause, logCause } = action;
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeSession(auth.actor, id, access);
    if (denied) return authErrorResponse(denied);
    return await handle(auth);
  } catch (error) {
    return routeFailure(error, consequence, moduleProcess, cause, logCause);
  }
}
