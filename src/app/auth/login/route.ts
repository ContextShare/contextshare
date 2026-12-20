import { NextRequest, NextResponse } from 'next/server';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { OidcError } from '@/lib/oidc';
import { startLogin } from '@/lib/oidc-login';
import { ensureDatabaseSchema } from '@/lib/setup-schema';
import { setOidcStateCookie } from '@/lib/web-session';
import { logError } from '@/lib/logging';
import { boundedText } from '@/lib/bounded-body';
import { loginPreference, type RememberHours } from '@/lib/browser-retention';

export const dynamic = 'force-dynamic';

/**
 * Back to the login page with an error code. Without OIDC configuration there
 * is no trusted public origin (behind a proxy request.url may be the bind
 * address), so a relative Location is used.
 */
function loginPage(origin: string | null, code: string) {
  const path = `/login?auth_error=${encodeURIComponent(code)}`;
  if (origin) return NextResponse.redirect(new URL(path, origin), 303);
  return new NextResponse(null, { status: 303, headers: { Location: path, 'Cache-Control': 'no-store' } });
}

/** Start Casdoor sign-in: store state/nonce/PKCE, then redirect to the IdP. */
async function begin(request: NextRequest) {
  try { await ensureDatabaseSchema(); }
  catch { return loginPage(null, 'LOGIN_START_FAILED'); }
  const oidc = await effectiveOidcConfig();
  // Fail closed: without complete OIDC configuration nobody can sign in.
  if (!oidc.enabled) return loginPage(null, 'OIDC_DISABLED');

  let next = request.nextUrl.searchParams.get('next');
  let hours: RememberHours = 0;
  if (request.method === 'POST') {
    // Remembering a browser requires an explicit choice on our own origin.
    // A link, third-party POST or tampered callback must never extend a login.
    const site = request.headers.get('sec-fetch-site');
    if (request.headers.get('origin') !== oidc.config.appOrigin || (site && site !== 'same-origin') ||
        request.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
      return loginPage(oidc.config.appOrigin, 'LOGIN_START_FAILED');
    }
    const body = await boundedText(request, 8192).catch(() => null);
    if (body === null) return loginPage(oidc.config.appOrigin, 'LOGIN_START_FAILED');
    const form = new URLSearchParams(body);
    const preference = loginPreference(form);
    if (preference === null) return loginPage(oidc.config.appOrigin, 'LOGIN_START_FAILED');
    hours = preference;
    next = form.get('next');
  }
  try {
    const { redirectUrl, browserValue } = await startLogin(oidc.config, next, fetch, new Date(), hours);
    const response = NextResponse.redirect(redirectUrl, 303);
    setOidcStateCookie(response, browserValue);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    logError({
      consequence: 'Unable to start sign-in',
      moduleProcess: 'OIDC login / authorization request',
      cause: error instanceof OidcError ? error.message : 'discovery or login state storage failed',
      error: error instanceof OidcError ? undefined : error,
    });
    return loginPage(oidc.config.appOrigin, error instanceof OidcError ? error.code : 'LOGIN_START_FAILED');
  }
}

export const GET = begin;
export const POST = begin;
