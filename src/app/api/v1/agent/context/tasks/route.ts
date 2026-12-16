import { NextRequest } from 'next/server';
import { contextError, contextJson } from '@/lib/context-response';
import { contextCursor, contextOffset, listContextTasks } from '@/lib/context-tasks';
import { LifecycleError } from '@/lib/session-writer-lock';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const token = request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const params = request.nextUrl.searchParams;
    const level = params.get('level');
    if (params.getAll('level').length !== 1 || (level !== 'L2' && level !== 'L3')) {
      throw new LifecycleError('INVALID_CONTEXT_LEVEL', 400);
    }
    return contextJson(await listContextTasks(token, level, contextOffset(params), contextCursor(params)));
  } catch (error) { return contextError(error); }
}
