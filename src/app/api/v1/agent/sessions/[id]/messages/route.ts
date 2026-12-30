import { recordJson } from '@/lib/agent-recording-route';
import { appendMessagesToSession } from '@/lib/recording-store';
import { appendMessagesSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

/**
 * Agent message recording: `POST /api/v1/agent/sessions/<id>/messages` with
 * Authorization: Bearer <access-token>. Append-only; returns the structured
 * agent envelope on failure.
 */
export const POST = recordJson({
  consequence: 'Unable to append messages', operation: 'append message request',
  cause: 'token verification, validation, or message persistence failed',
  schema: appendMessagesSchema,
  nextSteps: [
    'Send { "messages": [ { "role": "user|assistant|system|tool|correction", "content": "..." } ] }.',
    'Stay within the protocol limits (max_messages_per_request, max_content_chars).',
  ],
}, (sessionId, body, token) => appendMessagesToSession({
  sessionId,
  messages: body.messages,
  suggestedTitle: body.suggested_session_title,
  canRenameSession: token.canRenameSession,
  actor: `ai:${token.tokenId}`,
}));
