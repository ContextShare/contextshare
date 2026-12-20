import { NextRequest, NextResponse } from 'next/server';
import { profileStats } from '@/lib/profile-stats';
import { logError } from '@/lib/logging';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

async function accountUrl() {
  const oidc = await effectiveOidcConfig();
  if (!oidc.enabled) return null;
  const issuer = new URL(oidc.config.issuer);
  if (issuer.username || issuer.password || issuer.search || issuer.hash) return null;
  return new URL('account', `${issuer.href.replace(/\/+$/, '')}/`).href;
}

export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) {
    const response = authErrorResponse(auth);
    response.headers.set('Cache-Control', headers['Cache-Control']);
    return response;
  }
  const { actor } = auth;
  if (actor.kind !== 'user') return NextResponse.json({ account_url: null, stats: null }, { headers });
  try {
    const stats = await profileStats(actor);
    if (!stats) return NextResponse.json({ error: 'Unable to load the profile because this account no longer exists.' }, { status: 401, headers });
    return NextResponse.json({ account_url: await accountUrl(), stats }, { headers });
  } catch (error) {
    logError({ consequence: 'Unable to load account statistics', moduleProcess: 'profile / account usage', cause: 'query failed', error });
    return NextResponse.json({ error: 'Unable to load account statistics because the profile query failed.' }, { status: 500, headers });
  }
}
