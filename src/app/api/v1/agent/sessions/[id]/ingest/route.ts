import { NextResponse, NextRequest } from 'next/server';
import { recordSession, recordingFailure } from '@/lib/agent-recording-route';
import { parseIngestPayload } from '@/lib/ingest';
import { saveParsedImport } from '@/lib/recording-import';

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

    const saved = await saveParsedImport(params.id, parsed, authResult);
    if (!saved.ok) {
      if (saved.code !== 'VALIDATION_ERROR') return recordingFailure(saved.code);
      return recordingFailure(saved.code, { details: saved.details }, saved.kind === 'messages' ? [
        'Keep each message under max_content_chars and send at most max_messages_per_request per call.',
      ] : undefined);
    }

    const { imported, hadMessages } = saved;
    const notice = imported.compactions > 0 && imported.messages === 0
      ? 'Imported a compact summary. No raw messages were included.'
      : imported.messages === 0 && hadMessages
        ? 'Everything in the payload was already recorded.'
        : 'Imported message-level content.';

    return NextResponse.json({ ok: true, session_id: params.id, imported, notice });
  });
}
