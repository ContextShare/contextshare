import type { NextRequest } from 'next/server';
import { importChatGPT, importSchema } from '@/lib/chatgpt-import';
import { importError, importResponse, readImportBody } from '@/lib/chatgpt-import-http';
import { maxBatchBytes } from '@/lib/chatgpt-contract';
import { readImportToken } from '@/lib/chatgpt-import-tokens';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const hash = readImportToken(request);
    const batch = await readImportBody(request,importSchema,maxBatchBytes);
    const receipt = request.headers.get('X-ContextShare-ChatGPT-Receipt') === '1';
    const response = importResponse(await importChatGPT(hash,batch,receipt));
    response.headers.set('X-ContextShare-ChatGPT-Order','following_message_ids');
    return response;
  } catch (error) {
    return importError(error);
  }
}
