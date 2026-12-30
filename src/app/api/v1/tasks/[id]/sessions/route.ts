import { authorizeSession } from '@/lib/session-access';
import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/ui-auth';
import { taskJson } from '@/lib/task-route';
import { linkTaskSession } from '@/lib/task-store';
import { linkTaskSessionSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** Associate a session with this task (one task per session). */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return taskJson(request, {
    access: { edit: params.id }, consequence: 'Unable to link session', taskError: 'reference',
    operation: 'link session', cause: 'session link write failed',
  }, linkTaskSessionSchema, async ({ auth, consequence, human }, body) => {
    const sessionError = await authorizeSession(auth.actor, body.session_id, consequence);
    if (sessionError) return authErrorResponse(sessionError);
    const session = await linkTaskSession(params.id, body.session_id, human);
    if (!session) return NextResponse.json({ error: `${consequence}: task administration / session lookup - session not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, session_id: session.id, task_id: session.taskId });
  });
}
