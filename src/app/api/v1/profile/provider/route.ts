import { NextRequest, NextResponse } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { boundedText } from '@/lib/bounded-body';
import { SESSION_COOKIE, setOidcStateCookie } from '@/lib/web-session';
import { readOidcConfig } from '@/lib/oidc-config';
import { providerForProfile, beginProviderChange, ProviderError, providerChange } from '@/lib/oidc-provider';

export const dynamic='force-dynamic';
function reply(data:object,status=200) {
  return NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}
async function handle(request:NextRequest) {
  const auth=await authenticateUi(request);
  if ('error' in auth) return reply({code:auth.code},auth.status);
  if (auth.actor.kind!=='user' || auth.method!=='oidc') return reply({code:'OIDC_SIGN_IN_REQUIRED'},403);
  try {
    const browser=request.cookies.get(SESSION_COOKIE)?.value;
    if (request.method==='GET') return reply(await providerForProfile(auth.actor.isAdmin,browser ?? ''));
    const config=readOidcConfig();
    if (!auth.actor.isAdmin || !browser || !config.enabled || request.headers.get('origin')!==config.config.appOrigin ||
        request.headers.get('content-type')?.split(';')[0].trim()!=='application/json') return reply({code:'FORBIDDEN'},403);
    const body=providerChange.safeParse(await boundedText(request,8192).then(JSON.parse).catch(()=>null));
    if (!body.success) return reply({code:'INVALID_PROVIDER_SETTINGS'},400);
    const pending=await beginProviderChange(body.data,browser,auth.userId);
    const response=reply({url:pending.url});
    setOidcStateCookie(response,pending.cookie);
    return response;
  } catch (error) {
    if (error instanceof ProviderError) return reply({code:error.code},error.status);
    return reply({code:'PROVIDER_UNAVAILABLE'},503);
  }
}
export const GET=handle;
export const POST=handle;
