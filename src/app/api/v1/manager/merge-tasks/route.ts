import { NextRequest, NextResponse } from 'next/server';
import { projectRequest } from '@/lib/project-access';
import { listMergeTasks, mergeTaskJson } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

/** Pending AI merge tasks for an agent to work (manage_projects). */
export async function GET(request: NextRequest) {
  const consequence = 'Unable to list merge tasks';
  return projectRequest(request, 'write', {
    consequence, area: 'merge tasks', operation: 'list',
    cause: 'merge task query failed',
  }, async () => {
    const status = request.nextUrl.searchParams.get('status') || 'pending';
    if (!['pending', 'completed', 'cancelled'].includes(status)) {
      return NextResponse.json({ error: `${consequence}: merge tasks / query validation - status must be pending, completed or cancelled`, code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    const rows = await listMergeTasks(status as 'pending');
    return NextResponse.json({ merge_tasks: rows.map(mergeTaskJson) });
  });
}
