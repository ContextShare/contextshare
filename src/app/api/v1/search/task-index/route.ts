import { NextResponse } from 'next/server';
import { searchEndpoint } from '@/lib/search-access';
import { taskSearchIndex } from '@/lib/task-search-index';

export const dynamic = 'force-dynamic';

export const GET = searchEndpoint(async (request, actor, enhanced) => {
  const params = request.nextUrl.searchParams;
  const id = params.get('task_id');
  const page = params.get('page') ?? '1';
  if (!id || id.length > 256 || id.includes('\0') || !/^[1-9]\d{0,5}$/.test(page) ||
      params.getAll('task_id').length !== 1 || params.getAll('page').length > 1 ||
      Array.from(params.keys()).some(k => !['task_id', 'page'].includes(k))) {
    return NextResponse.json({error: 'Invalid task or page.'}, {status: 400});
  }
  const data = await taskSearchIndex(actor, id, Number(page), enhanced);
  return data ? NextResponse.json(data) : NextResponse.json({error: 'Task unavailable.'}, {status: 404});
}, true);
