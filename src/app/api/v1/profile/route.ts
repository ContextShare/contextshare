import type { NextRequest } from 'next/server';
import { privateJson, privateResponse } from '@/lib/private-json';
import { profileStats } from '@/lib/profile-stats';
import { logError } from '@/lib/logging';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

async function accountUrl() {
  const oidc = await effectiveOidcConfig();
  if (!oidc.enabled) return null;
  const issuer = new URL(oidc.config.issuer);
  if (issuer.username || issuer.password || issuer.search || issuer.hash) return null;
  return new URL('account', `${issuer.href.replace(/\/+$/, '')}/`).href;
}

export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return privateResponse(authErrorResponse(auth));
  const { actor } = auth;
  if (actor.kind !== 'user') return privateJson({ account_url: null, stats: null });
  try {
    const stats = await profileStats(actor);
    if (!stats) return privateJson({ error: 'Unable to load the profile because this account no longer exists.' }, 401);
    return privateJson({ account_url: await accountUrl(), stats });
  } catch (error) {
    logError({ consequence: 'Unable to load account statistics', moduleProcess: 'profile / account usage', cause: 'query failed', error });
    return privateJson({ error: 'Unable to load account statistics because the profile query failed.' }, 500);
  }
}
