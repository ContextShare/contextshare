import { authorizeSession } from '@/lib/session-access';
import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/ui-auth';
import { taskRequest } from '@/lib/task-route';
import { unlinkTaskSession } from '@/lib/task-store';

export const dynamic = 'force-dynamic';

/** Detach a session from this task. */
export async function DELETE(request: NextRequest, { params }: { params: { id: string; sessionId: string } }) {
  return taskRequest(request, {
    access: { edit: params.id }, consequence: 'Unable to unlink session',
    operation: 'unlink session', cause: 'session unlink write failed',
  }, async ({ auth, consequence, human }) => {
    const sessionError = await authorizeSession(auth.actor, params.sessionId, consequence);
    if (sessionError) return authErrorResponse(sessionError);
    const session = await unlinkTaskSession(params.id, params.sessionId, human);
    if (!session) return NextResponse.json({ error: `${consequence}: task administration / session lookup - session not linked to this task`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, session_id: session.id, task_id: session.taskId });
  });
}
