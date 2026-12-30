import { NextResponse, NextRequest } from 'next/server';
import { recordSession, recordingFailure } from '@/lib/agent-recording-route';
import { db } from '@/lib/db';
import { messages } from '@/lib/schema';
import { appendMessagesToSession, recordCompaction } from '@/lib/recording-store';
import { appendMessagesSchema, createCompactSchema } from '@/lib/validations';
import { parseIngestPayload } from '@/lib/ingest';
import { dedupeNewMessages } from '@/lib/import-merge';
import { eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

/**
 * Forgiving agent ingestion: `POST /api/v1/agent/sessions/<id>/ingest`. Accepts
 * raw JSON `{ messages }` or `{ summary }`, `<PCP_INGEST>`/`<PCP_COMPACT>`/legacy
 * `<PCP_APPEND>` blocks, ChatML-like arrays, or transcript text, and normalizes
 * into messages and/or a compaction. Already-recorded messages are skipped.
 * On failure it returns structured retry guidance, not a vague error.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return recordSession(request, params.id, {
    consequence: 'Unable to ingest content', operation: 'forgiving ingest request',
    cause: 'token verification, payload parsing, or persistence failed',
  }, async authResult => {
    const rawBody = await request.text().catch(() => '');
    const parsed = parseIngestPayload(rawBody);

    if (parsed.kind === 'error') {
      return recordingFailure('UNPARSEABLE_PAYLOAD', { reason: parsed.reason });
    }

    const actor = `ai:${authResult.tokenId}`;
    let compactionsImported = 0;

    // Record a compaction when present (compact-only or mixed).
    if (parsed.kind === 'compact' || parsed.kind === 'mixed') {
      const validation = createCompactSchema.safeParse(parsed.compact);
      if (!validation.success) {
        return recordingFailure('VALIDATION_ERROR', { details: validation.error.errors });
      }
      const stored = await recordCompaction({ sessionId: params.id, compact: parsed.compact, actor });
      if (!stored.ok) return recordingFailure(stored.code);
      compactionsImported = 1;
    }

    // Append message rows not already present (compact-only has none).
    const incoming = parsed.kind === 'mixed' || parsed.kind === 'messages' ? parsed.messages : [];
    let messagesImported = 0;
    let duplicatesSkipped = 0;

    if (incoming.length > 0) {
      const existing = await db
        .select({ role: messages.role, content: messages.content })
        .from(messages)
        .where(eq(messages.sessionId, params.id));
      const deduped = dedupeNewMessages(incoming, existing);
      duplicatesSkipped = deduped.skipped;

      if (deduped.fresh.length > 0) {
        const validation = appendMessagesSchema.safeParse({ messages: deduped.fresh });
        if (!validation.success) {
          return recordingFailure('VALIDATION_ERROR', { details: validation.error.errors }, [
            'Keep each message under max_content_chars and send at most max_messages_per_request per call.',
          ]);
        }
        const result = await appendMessagesToSession({
          sessionId: params.id,
          messages: validation.data.messages,
          // A restricted token cannot rename; drop the suggestion rather than
          // failing the whole ingest.
          suggestedTitle: authResult.canRenameSession ? parsed.suggestedTitle : undefined,
          canRenameSession: authResult.canRenameSession,
          actor,
        });
        if (!result.ok) return recordingFailure(result.code);
        messagesImported = result.messages.length - result.duplicates;
      }
    }

    const events = (messagesImported > 0 ? 1 : 0) + compactionsImported;
    const notice = compactionsImported > 0 && messagesImported === 0
      ? 'Imported a compact summary. No raw messages were included.'
      : messagesImported === 0 && incoming.length > 0
        ? 'Everything in the payload was already recorded.'
        : 'Imported message-level content.';

    return NextResponse.json({
      ok: true,
      session_id: params.id,
      imported: { messages: messagesImported, compactions: compactionsImported, events, duplicates_skipped: duplicatesSkipped },
      notice,
    });
  });
}
