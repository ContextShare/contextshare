import { NextRequest } from 'next/server';
import { contextError, contextJson } from '@/lib/context-response';
import { detailQuery, readContextTask, readContextVersions } from '@/lib/context-tasks';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}:{params:{id:string}}) {
  try {
    const token = request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const {offset, versions, revision, cursor} = detailQuery(request.nextUrl.searchParams);
    return contextJson(versions || revision !== null
      ? await readContextVersions(token, params.id, offset, revision, cursor)
      : await readContextTask(token, params.id, offset, cursor));
  } catch (error) { return contextError(error); }
}
