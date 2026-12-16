import type { NextRequest } from 'next/server';
import { taskAssets } from '@/lib/task-assets/http';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}: {params: {task_id: string; id: string}}) {
  return taskAssets(request, params);
}

export async function PATCH(request: NextRequest, {params}: {params: {task_id: string; id: string}}) {
  return taskAssets(request, params);
}
