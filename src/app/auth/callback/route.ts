import { NextRequest, NextResponse } from 'next/server';
import { effectiveOidcConfig, finishProviderChange } from '@/lib/oidc-provider';
import { completeLogin } from '@/lib/oidc-login';
import { logError } from '@/lib/logging';
import {
  OIDC_STATE_COOKIE,
  SESSION_COOKIE,
  clearOidcStateCookie,
  clearSessionCookies,
  setSessionCookies,
} from '@/lib/web-session';

export const dynamic = 'force-dynamic';

/**
 * Casdoor redirect target (PCP_OIDC_REDIRECT_URI, path /auth/callback).
 * Creates a brand-new browser session on success (any previous session cookie
 * is revoked first) and never creates a session on any failure.
 */
export async function GET(request: NextRequest) {
  const oidc = await effectiveOidcConfig();

  const trial = request.cookies.get(OIDC_STATE_COOKIE)?.value;
  if (trial?.startsWith('trial_') && oidc.enabled) {
    const verified = await finishProviderChange(trial,request.cookies.get(SESSION_COOKIE)?.value ?? '',
      request.nextUrl.searchParams).catch(()=>false);
    const response = NextResponse.redirect(new URL('/profile?provider='+(verified ? 'saved' : 'failed'),oidc.config.appOrigin),303);
    clearOidcStateCookie(response);
    response.headers.set('Cache-Control','private, no-store');
    return response;
  }

  const deny = (code: string) => {
    const path = `/login?auth_error=${encodeURIComponent(code)}`;
    // Without OIDC configuration there is no trusted public origin, so use a
    // relative Location rather than the (possibly internal) request URL.
    const response = oidc.enabled
      ? NextResponse.redirect(new URL(path, oidc.config.appOrigin), 303)
      : new NextResponse(null, { status: 303, headers: { Location: path } });
    clearOidcStateCookie(response);
    clearSessionCookies(response);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };

  if (!oidc.enabled) return deny('OIDC_DISABLED');

  try {
    const params = request.nextUrl.searchParams;
    const result = await completeLogin(
      oidc.config,
      { code: params.get('code'), state: params.get('state'), error: params.get('error') },
      request.cookies.get(OIDC_STATE_COOKIE)?.value, fetch, new Date(),
      { previous: request.cookies.get(SESSION_COOKIE)?.value, userAgent: request.headers.get('user-agent') },
    );

    if (!result.ok) {
      console.warn(`Sign-in denied: OIDC login / callback - ${result.code}: ${result.reason}`);
      return deny(result.code);
    }

    const { session } = result;
    const response = NextResponse.redirect(new URL(result.returnTo, oidc.config.appOrigin), 303);
    clearOidcStateCookie(response);
    setSessionCookies(response, session.sessionValue, session.csrfValue, session.maxAge);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    logError({
      consequence: 'Unable to complete sign-in',
      moduleProcess: 'OIDC login / callback',
      cause: 'login state lookup, user upsert or session creation failed',
      error,
    });
    return deny('LOGIN_FAILED');
  }
}
