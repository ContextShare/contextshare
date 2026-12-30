import type { NextRequest } from 'next/server';
import { importChatGPTForOwner } from '@/lib/chatgpt-import';
import { importSchema, maxBatchBytes } from '@/lib/chatgpt-contract';
import { readImportBody } from '@/lib/chatgpt-import-http';
import { withImportOwner } from '@/lib/chatgpt-import-tokens';

export const dynamic = 'force-dynamic';

export function POST(request: NextRequest) {
  return withImportOwner(request, () => readImportBody(request,importSchema,maxBatchBytes),
    (tx,owner,batch) => importChatGPTForOwner(tx,owner,'user:'+owner,batch));
}
