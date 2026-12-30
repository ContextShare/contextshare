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
    return importResponse(await importChatGPT(hash,batch));
  } catch (error) {
    return importError(error);
  }
}
