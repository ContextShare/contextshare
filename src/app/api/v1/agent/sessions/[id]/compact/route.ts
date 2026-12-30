import { recordJson } from '@/lib/agent-recording-route';
import { recordCompaction } from '@/lib/recording-store';
import { createCompactSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

/**
 * Agent compaction: `POST /api/v1/agent/sessions/<id>/compact`. Stores a durable
 * session summary when full message upload is impossible. Compactions are
 * additional records and never replace raw messages.
 */
export const POST = recordJson({
  consequence: 'Unable to record compaction', operation: 'compaction request',
  cause: 'token verification, validation, or compaction persistence failed',
  schema: createCompactSchema,
  nextSteps: ['Send { "summary": "...", "decisions": [...], "open_questions": [...] }. Only "summary" is required.'],
}, (sessionId, compact, token) => recordCompaction({
  sessionId, compact, actor: `ai:${token.tokenId}`,
}));
