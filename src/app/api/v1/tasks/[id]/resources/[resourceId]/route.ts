import { NextRequest, NextResponse } from 'next/server';
import { taskRequest } from '@/lib/task-route';
import { removeTaskResource } from '@/lib/task-store';

export const dynamic = 'force-dynamic';

/** Remove a bound resource. */
export async function DELETE(request: NextRequest, { params }: { params: { id: string; resourceId: string } }) {
  return taskRequest(request, {
    access: { edit: params.id }, consequence: 'Unable to remove resource',
    operation: 'remove resource', cause: 'resource delete failed',
  }, async ({ consequence, human }) => {
    const resource = await removeTaskResource(params.id, params.resourceId, human);
    if (!resource) return NextResponse.json({ error: `${consequence}: task administration / resource lookup - resource not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, id: resource.id });
  });
}
