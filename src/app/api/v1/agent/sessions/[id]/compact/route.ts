import type { NextRequest } from 'next/server';
import { recordJson } from '@/lib/agent-recording-route';
import { recordCompaction } from '@/lib/recording-store';
import { createCompactSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

/**
 * Agent compaction: `POST /api/v1/agent/sessions/<id>/compact`. Stores a durable
 * session summary when full message upload is impossible. Compactions are
 * additional records and never replace raw messages.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return recordJson(request, params.id, {
    consequence: 'Unable to record compaction', operation: 'compaction request',
    cause: 'token verification, validation, or compaction persistence failed',
    schema: createCompactSchema,
    nextSteps: ['Send { "summary": "...", "decisions": [...], "open_questions": [...] }. Only "summary" is required.'],
  }, (compact, token) => recordCompaction({
    sessionId: params.id, compact, actor: `ai:${token.tokenId}`,
  }));
}
