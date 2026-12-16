import { NextRequest } from 'next/server';
import { contextError, contextJson } from '@/lib/context-response';
import { contextOffset, readContextTask } from '@/lib/context-tasks';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}:{params:{id:string}}) {
  try {
    const token = request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    return contextJson(await readContextTask(token, params.id, contextOffset(request.nextUrl.searchParams)));
  } catch (error) { return contextError(error); }
}
