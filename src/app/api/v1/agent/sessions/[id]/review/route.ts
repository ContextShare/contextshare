import { NextResponse } from 'next/server';
import { recordSession } from '@/lib/agent-recording-route';
import { transcriptMessages } from '@/lib/session-store';

export const dynamic = 'force-dynamic';

/**
 * Agent-scoped message read. Unlike the admin `/sessions/:id/review` (UI token),
 * this endpoint accepts the session access token and returns only that session's
 * messages. This is how an agent discovers the conversation history it should
 * include when recording.
 */
export const GET = recordSession({
  consequence: 'Unable to read messages', operation: 'scoped message read',
  cause: 'token verification or message query failed',
}, async id => {
  const messages = await transcriptMessages(id);
  return NextResponse.json({ session_id: id, message_count: messages.length, messages });
});
