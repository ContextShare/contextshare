import { NextRequest } from 'next/server';
import { contextError, contextJson } from '@/lib/context-response';
import { detailQuery, readContextTask, readContextVersions } from '@/lib/context-tasks';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}:{params:{id:string}}) {
  try {
    const token = request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const {offset, versions, revision} = detailQuery(request.nextUrl.searchParams);
    return contextJson(versions || revision !== null
      ? await readContextVersions(token, params.id, offset, revision)
      : await readContextTask(token, params.id, offset));
  } catch (error) { return contextError(error); }
}
