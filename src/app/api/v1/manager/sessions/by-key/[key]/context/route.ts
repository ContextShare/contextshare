import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { projectWrite } from '@/lib/project-access';
import { sessionContextSchema } from '@/lib/project-validations';
import { sessionByExternalKey } from '@/lib/manager-session-key';
import { applySessionContext } from '@/lib/sync-store';
import { stampSessionIdentity } from '@/lib/manager-store';
import { db } from '@/lib/db';
import { sessions, tasks } from '@/lib/schema';

export const dynamic = 'force-dynamic';

/**
 * Attach a session to a project and/or set its per-task context, from a
 * plugin running on one machine. Carries the plugin's `updated_at` and
 * `device_id`; resolved by the sync conflict policy (docs/protocol.md).
 */
export async function PATCH(request: NextRequest, { params }: { params: { key: string } }) {
  const consequence = 'Unable to sync session context';
  return projectWrite(request, {
    consequence, area: 'session sync', operation: 'apply context',
    cause: 'session lock, conflict record or update failed',
  }, sessionContextSchema, async (body, actor) => {
    const session = await sessionByExternalKey(params.key, consequence);
    if ('response' in session) return session.response;
    // Identity and task link are plain last-writer-wins (not sync-conflict
    // managed): whichever plugin last saw the session sets them.
    if (body.task_id) {
      const [task] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, body.task_id)).limit(1);
      if (!task) return NextResponse.json({ error: `${consequence}: session sync / task lookup - task_id does not exist`, code: 'NOT_FOUND' }, { status: 404 });
    }
    await stampSessionIdentity(session.id, { agentName: body.agent_name ?? undefined, deviceId: body.device_id });
    if (body.task_id !== undefined) {
      await db.update(sessions).set({ taskId: body.task_id, updatedAt: new Date() }).where(eq(sessions.id, session.id));
    }
    const base = Object.fromEntries(Object.entries(body.base_updated_at || {}).map(([k, v]) => [k, new Date(v as string)]));
    const outcome = await applySessionContext(session.id, {
      project_id: body.project_id, context_title: body.context_title, context_summary: body.context_summary,
    }, { at: new Date(body.updated_at), device: body.device_id, base }, actor);
    if (!outcome.ok) return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
    return NextResponse.json({ session_id: session.id, ...outcome });
  });
}
