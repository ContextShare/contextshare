import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { importError, importResponse, readImportBody } from '@/lib/chatgpt-import-http';
import { issueTokenSchema, manageImportTokens, revokeTokenSchema } from '@/lib/chatgpt-import-tokens';

export const dynamic = 'force-dynamic';

async function handle(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return importResponse({code:auth.code,error:auth.error},auth.status);
    if (auth.actor.kind !== 'user' || auth.method !== 'oidc') {
      return importResponse({code:'ACCOUNT_REQUIRED',error:'Sign in with your identity provider.'},403);
    }
    const change = request.method === 'POST' ? await readImportBody(request,issueTokenSchema)
      : request.method === 'PATCH' ? await readImportBody(request,revokeTokenSchema) : undefined;
    const result = await manageImportTokens(request,auth.actor.userId,change);
    return importResponse(result,request.method === 'POST' ? 201 : 200);
  } catch (error) {
    return importError(error);
  }
}

export {handle as GET, handle as POST, handle as PATCH};
