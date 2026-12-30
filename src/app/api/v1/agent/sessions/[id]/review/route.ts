import { NextResponse, NextRequest } from 'next/server';
import { recordSession } from '@/lib/agent-recording-route';
import { transcriptMessages } from '@/lib/session-store';

export const dynamic = 'force-dynamic';

/**
 * Agent-scoped message read. Unlike the admin `/sessions/:id/review` (UI token),
 * this endpoint accepts the session access token and returns only that session's
 * messages. This is how an agent discovers the conversation history it should
 * include when recording.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return recordSession(request, params.id, {
    consequence: 'Unable to read messages', operation: 'scoped message read',
    cause: 'token verification or message query failed',
  }, async () => {
    const messages = await transcriptMessages(params.id);
    return NextResponse.json({ session_id: params.id, message_count: messages.length, messages });
  });
}
