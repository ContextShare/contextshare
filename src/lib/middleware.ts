import type { NextRequest } from 'next/server';
import { authFailure, bearerToken } from '@/lib/auth-failure';
import { and, eq } from 'drizzle-orm';
import { serviceDiagnosticsEnabled } from '@/lib/service-diagnostics';
import { logError } from '@/lib/logging';
import { ADMIN_TOKEN_RECOVERY_URL, DEPLOYMENT_GUIDE_URL, configuredAdminToken } from '@/lib/admin-token';
import { resolveScopedToken } from '@/lib/scoped-token';

/**
 * Verify UI token and return session info
 */
export async function verifyUiToken(request: NextRequest) {
  const token = bearerToken(request.headers.get('authorization'), 'Unable to access: user authentication');
  if (typeof token !== 'string') return token;

  // Import here to avoid circular dependencies
  const { db } = await import('@/lib/db');
  const { uiAuth } = await import('@/lib/schema');
  const { verifyToken } = await import('@/lib/auth');

  try {
    const [stored] = await db.select().from(uiAuth).where(eq(uiAuth.id, 'ui_1'));
    
    if (!stored) {
      if (!(await serviceDiagnosticsEnabled())) {
        return authFailure(401, 'UNAUTHORIZED', 'Unable to sign in because the administrator credential is unavailable.');
      }
      if (configuredAdminToken()) {
        return {
          error: `Unable to log in: deployment credential setup / PCP_ADMIN_TOKEN reconciliation - PCP_ADMIN_TOKEN is configured, but the admin credential was not initialized in the database. Open the app home page to run setup again, or follow the deployment guide: ${DEPLOYMENT_GUIDE_URL}`,
          code: 'ADMIN_CREDENTIAL_NOT_INITIALIZED',
          status: 409,
          docsUrl: DEPLOYMENT_GUIDE_URL,
        } as const;
      }

      return {
        error: 'Unable to log in: first-run admin credential / deploy initialization - no admin credential exists yet. Deploy initialization should create it automatically when DATABASE_URL is configured; use the login page fallback initializer or redeploy after fixing DATABASE_URL.',
        code: 'SETUP_REQUIRED',
        status: 409,
        docsUrl: DEPLOYMENT_GUIDE_URL,
      } as const;
    }

    const isValid = await verifyToken(token, stored.tokenHash, stored.salt);

    if (!isValid) {
      if (!(await serviceDiagnosticsEnabled())) {
        return authFailure(401, 'UNAUTHORIZED', 'Unable to sign in because the administrator token is incorrect.');
      }
      const guidance = configuredAdminToken()
        ? 'this value does not match PCP_ADMIN_TOKEN. PCP_ADMIN_TOKEN owns the admin credential, so log in with exactly that env-var value (32+ characters), or change the env var and redeploy.'
        : 'no PCP_ADMIN_TOKEN is set, so the active token is the one PCP generated and printed once in your deploy/build logs (search for "generated first-login admin token"). On each deploy a fresh token is generated and the old one stops working. To choose your own stable token instead, set PCP_ADMIN_TOKEN (32+ characters) and redeploy — the env var then owns the credential and overrides the generated one.';
      return {
        error: `Unable to log in: user authentication / UI token verification - the admin token is incorrect. ${guidance}`,
        code: 'UNAUTHORIZED',
        status: 401,
        docsUrl: ADMIN_TOKEN_RECOVERY_URL,
      } as const;
    }

    // Token rotation may have won the race while scrypt was verifying the
    // submitted value. Only record a login for the credential we verified.
    const [verified] = await db
      .update(uiAuth)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(uiAuth.id, 'ui_1'), eq(uiAuth.tokenHash, stored.tokenHash), eq(uiAuth.salt, stored.salt)))
      .returning({id:uiAuth.id});
    if (!verified) return authFailure(401, 'UNAUTHORIZED',
      'Unable to sign in because the administrator token changed. Try again.');

    return {
      success: true,
      userId: 'admin',
    } as const;
  } catch (error) {
    logError({
      consequence: 'Unable to verify token',
      moduleProcess: 'user authentication / UI token verification',
      cause: 'database lookup, token hash verification, or last-used update failed',
      error,
    });
    return authFailure(500, 'INTERNAL_ERROR',
      'Unable to verify token: user authentication / UI token verification - internal error occurred');
  }
}

/**
 * Verify session token and return session info
 */
export async function verifySessionToken(request: NextRequest, sessionId: string, purpose: 'recording' | 'transcript' = 'recording') {
  const token = bearerToken(request.headers.get('authorization'), 'Unable to authenticate: session token validation');
  if (typeof token !== 'string') return token;
  const tokenPrefix = token.substring(0, 16); // First 16 chars of token for lookup

  // Temporary access codes (migration 019) grant the same append/read access as
  // a session token. Try them first; they share the bearer header shape.
  try {
    const { resolveAccessCode, touchAccessCode } = await import('@/lib/access-code');
    const resolved = await resolveAccessCode(token);
    if (resolved.status === 'ok') {
      if (resolved.row.sessionId !== sessionId) {
        return authFailure(403, 'SESSION_MISMATCH',
          `Unable to access: access code validation / session scope check - code is bound to session ${resolved.row.sessionId}, not ${sessionId}`);
      }
      await touchAccessCode(resolved.row.id);
      return { success: true, sessionId: resolved.row.sessionId, canRenameSession: true, tokenId: resolved.row.id } as const;
    }
    if (resolved.status !== 'unknown') {
      const label = resolved.status.replace(/_/g, ' ');
      const code = resolved.status === 'revoked' ? 'ACCESS_CODE_REVOKED' : resolved.status === 'idle_expired' ? 'ACCESS_CODE_IDLE_EXPIRED' : 'ACCESS_CODE_EXPIRED';
      return authFailure(401, code,
        `Unable to authenticate: access code validation / expiration check - the temporary access code is ${label}`);
    }
  } catch {
    // Not a resolvable access code; fall through to session-token verification.
  }

  const { db } = await import('@/lib/db');
  const { sessionTokens } = await import('@/lib/schema');
  const { verifyToken } = await import('@/lib/auth');

  try {
    // Find candidate tokens by prefix (quick lookup)
    const candidates = await db
      .select()
      .from(sessionTokens)
      .where(eq(sessionTokens.tokenPrefix, tokenPrefix))
      .limit(10);

    if (candidates.length === 0) {
      return authFailure(401, 'UNAUTHORIZED',
        'Unable to authenticate: session token validation / token prefix lookup - invalid token prefix');
    }

    // Find matching token by verifying each candidate
    let stored = null;
    for (const candidate of candidates) {
      const isValid = await verifyToken(token, candidate.tokenHash, candidate.salt);
      if (isValid) {
        stored = candidate;
        break;
      }
    }

    if (!stored) {
      return authFailure(401, 'UNAUTHORIZED',
        'Unable to authenticate: session token validation / token hash verification - invalid token signature');
    }

    // Check revoked
    if (stored.revoked) {
      return authFailure(401, 'TOKEN_REVOKED',
        'Unable to authenticate: session token validation / revocation check - token has been revoked');
    }

    // Check expired
    if (stored.expiresAt && stored.expiresAt < new Date()) {
      return authFailure(401, 'TOKEN_EXPIRED',
        'Unable to authenticate: session token validation / expiration check - token has expired');
    }

    // Check session match
    if (stored.sessionId !== sessionId) {
      return authFailure(403, 'SESSION_MISMATCH',
        `Unable to access: session token validation / session scope check - token is scoped to session ${stored.sessionId}, not ${sessionId}`);
    }

    if (stored.id.startsWith('resume_') && purpose !== 'transcript') {
      return authFailure(403, 'FORBIDDEN',
        'Unable to record: session token validation / scope check - resume tokens only read the selected transcript');
    }

    // Verify token
    const isValid = await verifyToken(token, stored.tokenHash, stored.salt);
    
    if (!isValid) {
      return authFailure(401, 'UNAUTHORIZED',
        'Unable to authenticate: session token validation / final token hash verification - invalid token signature');
    }

    // Update last used
    await db
      .update(sessionTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(sessionTokens.id, stored.id));

    return {
      success: true,
      sessionId: stored.sessionId,
      canRenameSession: stored.canRenameSession,
      tokenId: stored.id,
    } as const;
  } catch (error) {
    logError({
      consequence: 'Unable to verify token',
      moduleProcess: 'session token validation / scoped token verification',
      cause: 'token prefix lookup, hash verification, scope check, or last-used update failed',
      error,
    });
    return authFailure(500, 'INTERNAL_ERROR',
      'Unable to verify token: session token validation / scoped token verification - internal error occurred');
  }
}

/**
 * Verify a scoped token (the global token manager layer). On success returns
 * the resolved token with its scope and permissions so routes can enforce
 * least privilege without touching the admin credential.
 */
export async function verifyScopedToken(request: NextRequest) {
  const token = bearerToken(request.headers.get('authorization'), 'Unable to authenticate: scoped token validation');
  if (typeof token !== 'string') return token;
  const resolved = await resolveScopedToken(token);
  if (!resolved) {
    return authFailure(401, 'UNAUTHORIZED',
      'Unable to authenticate: scoped token validation / token resolution - invalid, revoked, or expired scoped token');
  }

  return { success: true, token: resolved } as const;
}
