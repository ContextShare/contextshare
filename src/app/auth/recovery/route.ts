import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from '@/lib/bounded-body';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { redeemRecovery } from '@/lib/recovery-login';
import { clearOidcStateCookie, lookupWebSession, SESSION_COOKIE, setSessionCookies } from '@/lib/web-session';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const body = z.object({ token: z.string().max(128) }).strict();
const deny = () => NextResponse.json({
  code: 'RECOVERY_DENIED', error: 'Unable to sign in. Account recovery could not verify this request.',
}, { status: 401, headers });

export async function POST(request: NextRequest) {
  try {
    const oidc = await effectiveOidcConfig();
    // No cookie exists yet to carry a CSRF secret. Match the configured
    // public origin and require a non-simple same-origin JSON request.
    if (!oidc.enabled || request.headers.get('origin') !== oidc.config.appOrigin ||
        request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        request.headers.get('x-contextshare-recovery') !== '1' || request.headers.has('authorization') ||
        (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) return deny();
    const parsed = body.safeParse(await boundedText(request, 512).then(JSON.parse).catch(() => null));
    if (!parsed.success) return deny();
    const browser = request.cookies.get(SESSION_COOKIE)?.value;
    if (browser && (await lookupWebSession(browser)).found) return deny();
    const session = await redeemRecovery(oidc.config, parsed.data.token, request.headers.get('user-agent'));
    if (!session) return deny();
    const response = NextResponse.json({ signed_in: true }, { headers });
    clearOidcStateCookie(response);
    setSessionCookies(response, session.sessionValue, session.csrfValue, session.maxAge);
    return response;
  } catch {
    return NextResponse.json({
      code: 'RECOVERY_UNAVAILABLE', error: 'Unable to sign in. Account recovery could not reach the session store.',
    }, { status: 503, headers });
  }
}
