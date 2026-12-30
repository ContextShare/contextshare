import type { NextRequest } from 'next/server';
import { privateJson } from '@/lib/private-json';
import { boundedJson } from '@/lib/bounded-body';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { manageRecovery, recoveryChange } from '@/lib/recovery-login';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE } from '@/lib/web-session';

export const dynamic = 'force-dynamic';
function problem(status: number, code: string, cause: string) {
  return privateJson({ code, error: `Unable to manage your recovery token. Account security could not verify ${cause}.` }, status);
}

async function recovery(request: NextRequest, change: boolean) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return problem(auth.status, auth.code, 'this session');
    const browser = request.cookies.get(SESSION_COOKIE)?.value;
    const oidc = await effectiveOidcConfig();
    if (auth.actor.kind !== 'user' || !browser || !oidc.enabled) {
      return problem(403, 'OIDC_REQUIRED', 'your OIDC sign-in');
    }

    let input;
    if (change) {
      if (request.headers.get('origin') !== oidc.config.appOrigin ||
          request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return problem(403, 'INVALID_ORIGIN', 'the request origin or format');
      }
      const parsed = recoveryChange.safeParse(await boundedJson(request, 1024));
      if (!parsed.success) return problem(400, 'INVALID_RECOVERY_REQUEST', 'the token request');
      input = parsed.data;
    }
    const result = await manageRecovery(oidc.config, auth.userId, browser, input);
    if ('denied' in result) return problem(403, 'FRESH_OIDC_REQUIRED', 'a recent OIDC sign-in');
    if ('conflict' in result) return problem(409, 'RECOVERY_CHANGED', 'the current token revision');
    return privateJson(result);
  } catch {
    // Driver exceptions can contain bound parameters. Keep them out of logs.
    return problem(503, 'RECOVERY_UNAVAILABLE', 'the account record');
  }
}

export const GET = (request: NextRequest) => recovery(request, false);
export const POST = (request: NextRequest) => recovery(request, true);
