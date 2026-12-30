import { NextRequest, NextResponse } from 'next/server';
import { authenticateUi, requireAdmin, authErrorResponse, providerSignInRequired } from '@/lib/ui-auth';
import { configuredAdminToken, storeAdminToken, validateAdminToken } from '@/lib/admin-token';
import { ensureDatabaseSchema } from '@/lib/setup-schema';
import { routeFailure } from '@/lib/route-error';

export const dynamic = 'force-dynamic';

export async function PATCH(request: NextRequest) {
  try {
    await ensureDatabaseSchema();

    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);
    if (authResult.method === 'recovery') return authErrorResponse(providerSignInRequired());
    const denied = requireAdmin(authResult.actor, 'Unable to update admin token');
    if (denied) return authErrorResponse(denied);

    if (configuredAdminToken()) {
      return NextResponse.json(
        {
          error: 'Unable to update admin token: admin settings / custom token update - PCP_ADMIN_TOKEN is configured and owns the admin credential',
          code: 'ENV_TOKEN_CONFIGURED',
        },
        { status: 409 },
      );
    }

    const body = await request.json().catch(() => ({}));
    const newToken = typeof body.new_token === 'string' ? body.new_token.trim() : '';
    const validationError = validateAdminToken(newToken);
    if (validationError) {
      return NextResponse.json(
        {
          error: `Unable to update admin token: admin settings / custom token validation - ${validationError}`,
          code: 'INVALID_TOKEN',
        },
        { status: 400 },
      );
    }

    // Mark as user-set so deploy initialization never auto-rotates it.
    await storeAdminToken(newToken, 'user');
    return NextResponse.json({ success: true, message: 'Admin token updated. Use the new token on the next login.' });
  } catch (error) {
    return routeFailure(error, 'Unable to update admin token', 'admin settings / custom token update',
      'token verification, request parsing, or token hash storage failed');
  }
}
