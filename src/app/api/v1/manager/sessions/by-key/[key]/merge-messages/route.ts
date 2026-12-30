import { NextRequest, NextResponse } from 'next/server';
import { projectWrite } from '@/lib/project-access';
import { mergeMessagesSchema } from '@/lib/project-validations';
import { sessionByExternalKey } from '@/lib/manager-session-key';
import { mergeSessionMessages } from '@/lib/sync-store';
import { stampSessionIdentity } from '@/lib/manager-store';

export const dynamic = 'force-dynamic';

/**
 * Append-only multi-machine message merge: messages carry the plugin's own
 * message id; ids PCP already holds are skipped, the rest are appended in
 * timestamp order. Existing messages are never changed.
 */
export async function POST(request: NextRequest, { params }: { params: { key: string } }) {
  const consequence = 'Unable to merge messages';
  return projectWrite(request, {
    consequence, area: 'session sync', operation: 'merge messages',
    cause: 'session lock or message insert failed', validation: 'message',
  }, mergeMessagesSchema, async (body, actor) => {
    const session = await sessionByExternalKey(params.key, consequence);
    if ('response' in session) return session.response;
    const outcome = await mergeSessionMessages(session.id, body.messages, body.device_id, actor);
    if (!outcome.ok) return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
    await stampSessionIdentity(session.id, { agentName: body.agent_name ?? undefined, deviceId: body.device_id });
    return NextResponse.json({ session_id: session.id, ...outcome });
  });
}
