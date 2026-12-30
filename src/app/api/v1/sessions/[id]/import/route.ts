import { NextResponse, type NextRequest } from 'next/server';
import { sessionRequest } from '@/lib/session-route';
import { agentErrorBody } from '@/lib/agent-errors';
import { parseIngestPayload } from '@/lib/ingest';
import { saveParsedImport } from '@/lib/recording-import';

export const dynamic = 'force-dynamic';

// Human paste-import allows a larger batch than the per-request agent limit.
const MAX_IMPORT_MESSAGES = 500;

/**
 * Human fallback import: `POST /api/v1/sessions/<id>/import` (UI token). Accepts
 * the same forgiving formats as agent ingest (a `{ messages }` block, an agent
 * wrapper object, `<PCP_APPEND>`/`<PCP_COMPACT>`, ChatML, or raw transcript) and
 * records it, skipping messages already present so re-pasting merges cleanly.
 * Body: `{ "payload": "<pasted text>" }` or the raw pasted text.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return sessionRequest(request, params.id, {
    access: 'Unable to import into session', consequence: 'Unable to import session content',
    moduleProcess: 'session import / paste import transaction',
    cause: 'auth, payload parsing, dedup, or persistence failed',
  }, async () => {
    const raw = await request.text().catch(() => '');
    // Accept either { payload: "..." } JSON or the raw pasted text directly.
    let payload = raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.payload === 'string') {
        payload = parsed.payload;
      }
    } catch {
      // Not a JSON envelope; treat the body as the pasted text.
    }

    const result = parseIngestPayload(payload, { maxMessages: MAX_IMPORT_MESSAGES });

    if (result.kind === 'error') return NextResponse.json({
      error: 'Unable to import: session import / payload parsing - the pasted text did not match any supported format',
      code: 'UNPARSEABLE_PAYLOAD', reason: result.reason,
      hint: 'Paste a { "messages": [...] } block, an agent fallback JSON, a <PCP_COMPACT> block, or a plain transcript.',
    }, { status: 422 });

    const saved = await saveParsedImport(params.id, result, 'human:import');
    if (!saved.ok) return NextResponse.json({
      error: `Unable to import ${saved.kind}: session import / ${saved.code}`, code: saved.code,
    }, { status: agentErrorBody(saved.code).status });

    const { imported, hadMessages } = saved;
    const notice = imported.compactions > 0 && imported.messages === 0
      ? 'Imported a compact summary. No raw messages were included.'
      : imported.messages === 0 && hadMessages
        ? 'Everything in the paste was already recorded.'
        : `Imported ${imported.messages} message(s)${imported.compactions ? ' and a compact summary' : ''}.`;

    return NextResponse.json({
      success: true, ok: true, session_id: params.id, imported, skipped: imported.duplicates_skipped, notice,
    });
  });
}
