import type { NextRequest } from 'next/server';
import { readImportBody } from '@/lib/chatgpt-import-http';
import { issueTokenSchema, manageImportTokens, revokeTokenSchema, withImportOwner } from '@/lib/chatgpt-import-tokens';

export const dynamic = 'force-dynamic';

function handle(request: NextRequest) {
  return withImportOwner(request, async () => request.method === 'POST' ? readImportBody(request,issueTokenSchema)
    : request.method === 'PATCH' ? readImportBody(request,revokeTokenSchema) : undefined,
  manageImportTokens, request.method === 'POST' ? 201 : 200);
}

export {handle as GET, handle as POST, handle as PATCH};
