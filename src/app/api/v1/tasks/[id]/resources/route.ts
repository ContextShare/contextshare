import { NextRequest, NextResponse } from 'next/server';
import { taskJson } from '@/lib/task-route';
import { addTaskResource } from '@/lib/task-store';
import { addTaskResourceSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** Add a bound resource (key doc, remote source, or local path). */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return taskJson(request, {
    access: { edit: params.id }, consequence: 'Unable to add resource',
    operation: 'add resource', cause: 'resource insert failed',
  }, addTaskResourceSchema, async ({ human }, body) => {
    const resource = await addTaskResource(params.id, body, human);
    return NextResponse.json({
      success: true,
      id: resource.id,
      title: resource.title,
      url: resource.url,
      kind: resource.kind,
      source: resource.source,
      created_at: resource.createdAt.toISOString(),
    }, { status: 201 });
  });
}
