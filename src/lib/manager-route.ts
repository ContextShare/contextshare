import { NextResponse, type NextRequest } from 'next/server';
import { verifyScopedToken } from './middleware';
import { routeFailure } from './route-error';
import type { ResolvedScopedToken } from './scoped-token';

type ManagerAction = {
  permission: 'read_all' | 'create_sessions' | 'mint_tokens';
  consequence: string;
  operation: string;
  cause: string;
  logCause?: string;
};

// The context is required for path routes and absent for collection routes.
type RouteArgs<P> = [P] extends [void] ? [] : [context: { params: P }];

/** Check the capability before reading any input. Each handler must also
 * restrict its own resources to the token's folder or session. */
export function managerEndpoint<P = void>(
  action: ManagerAction,
  handle: (token: ResolvedScopedToken, request: NextRequest, ...args: RouteArgs<P>) => Promise<NextResponse>,
) {
  const { permission, consequence, operation, cause, logCause } = action;
  return async (request: NextRequest, ...args: RouteArgs<P>) => {
    try {
      const auth = await verifyScopedToken(request);
      if ('error' in auth) return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });
      if (!auth.token.permissions[permission]) return NextResponse.json({
        error: `${consequence}: scoped token permissions / ${permission} check - token lacks ${permission}`,
        code: 'FORBIDDEN',
      }, { status: 403 });
      return await handle(auth.token, request, ...args);
    } catch (error) {
      return routeFailure(error, consequence, `scoped token manager / ${operation}`, cause, logCause);
    }
  };
}
