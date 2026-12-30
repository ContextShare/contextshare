import { sql } from 'drizzle-orm';
import { sessions } from './schema';
import type { UiActor } from './ui-auth';

// An administrator or a linked identity may see the recording without
// owning the original conversation. Only the private import map can
// supply a destination. Its conversation_id is a PostgreSQL UUID.
export function chatGPTResumeUrl(actor: UiActor) {
  if (actor.kind !== 'user') return sql<string | null>`NULL`;
  return sql<string | null>`CASE WHEN ${sessions.agentName}='chatgpt-web'
    AND ${sessions.ownerUserId}=${actor.userId} AND ${sessions.sessionClass}='trusted'
    AND ${sessions.principal} IS NULL AND NOT ${sessions.public}
    AND NOT ${sessions.archived} AND ${sessions.mode}<>'locked'
    THEN (SELECT 'https://chatgpt.com/c/' || c.conversation_id::text
      FROM chatgpt_conversations c
      WHERE c.session_id=${sessions.id} AND c.owner_id=${sessions.ownerUserId}) END`;
}
