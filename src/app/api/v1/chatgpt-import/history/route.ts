import type { NextRequest } from 'next/server';
import { checkChatGPTOrder, importChatGPTForOwner } from '@/lib/chatgpt-import';
import { maxBatchBytes } from '@/lib/chatgpt-contract';
import { signedInHistoryRequest } from '@/lib/chatgpt-history';
import { readImportBody } from '@/lib/chatgpt-import-http';
import { withImportOwner } from '@/lib/chatgpt-import-tokens';

export const dynamic = 'force-dynamic';

export function POST(request: NextRequest) {
  return withImportOwner(request, () => readImportBody(request,signedInHistoryRequest,maxBatchBytes),
    (tx,owner,body) => 'check_message_ids' in body
      ? checkChatGPTOrder(tx,owner,body)
      : importChatGPTForOwner(tx,owner,'user:'+owner,body));
}
