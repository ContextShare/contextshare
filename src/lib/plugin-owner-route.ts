import type { NextRequest, NextResponse } from 'next/server';
import { authenticateUi, authErrorResponse } from './ui-auth';
import { pluginError } from './plugin-auth';

/** Connection management needs a signed-in user before the handler reads any input. */
export function pluginOwnerEndpoint<T extends NextResponse>(handle: (request: NextRequest, auth: { userId: string }) => Promise<T>) {
  return async (request: NextRequest) => {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    if (auth.actor.kind !== 'user') return pluginError('OIDC_SIGN_IN_REQUIRED', 403);
    return handle(request, auth);
  };
}
