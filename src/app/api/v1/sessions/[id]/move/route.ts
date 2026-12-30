import { NextRequest, NextResponse } from 'next/server';
import { moveSessionWithTask } from '@/lib/task-store';
import { sessionNotFound, sessionRequest } from '@/lib/session-route';

export const dynamic = 'force-dynamic';

/**
 * Move a session to another category, keeping its task consistent: the task's
 * category follows and every session bound to that task moves with it.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to move session';
  return sessionRequest(request, params.id, {
    consequence,
    moduleProcess: 'session administration / move session with task',
    cause: 'internal error occurred',
    logCause: 'session/task move failed',
  }, async auth => {
    const body = await request.json().catch(() => ({}));
    const topicId = body.topic_id === undefined || body.topic_id === null || body.topic_id === '' ? null : String(body.topic_id);

    const result = await moveSessionWithTask(params.id, topicId, `human:${auth.actor.userId}`);
    if (!result) return sessionNotFound(consequence);
    return NextResponse.json({ success: true, moved_session_ids: result.movedSessionIds, moved_task_id: result.movedTaskId });
  });
}
