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
export type UiHandler = (auth: Extract<UiAuthResult, { success: true }>) => Promise<NextResponse>;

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
