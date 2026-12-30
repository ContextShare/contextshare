import { NextResponse } from 'next/server';
import { sessionEndpoint } from '@/lib/session-route';
import { agentErrorBody } from '@/lib/agent-errors';
import { MAX_MESSAGES_PER_IMPORT } from '@/lib/agent-protocol';
import { parseIngestPayload } from '@/lib/ingest';
import { saveParsedImport } from '@/lib/recording-import';

export const dynamic = 'force-dynamic';

/**
 * Human fallback import: `POST /api/v1/sessions/<id>/import` (UI token). Accepts
 * the same forgiving formats as agent ingest (a `{ messages }` block, an agent
 * wrapper object, `<PCP_APPEND>`/`<PCP_COMPACT>`, ChatML, or raw transcript) and
 * records it, skipping messages already present so re-pasting merges cleanly.
 * Body: `{ "payload": "<pasted text>" }` or the raw pasted text.
 */
export const POST = sessionEndpoint({
  access: 'Unable to import into session', consequence: 'Unable to import session content',
  moduleProcess: 'session import / paste import transaction',
  cause: 'auth, payload parsing, dedup, or persistence failed',
}, async (params, request) => {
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

  const result = parseIngestPayload(payload, { maxMessages: MAX_MESSAGES_PER_IMPORT });

  if (result.kind === 'error') return NextResponse.json({
    error: 'Unable to import: session import / payload parsing - the pasted text did not match any supported format',
    code: 'UNPARSEABLE_PAYLOAD', reason: result.reason,
    hint: 'Paste a { "messages": [...] } block, an agent fallback JSON, a <PCP_COMPACT> block, or a plain transcript.',
  }, { status: 422 });

  const saved = await saveParsedImport(params.id, result, 'human:import');
  if (!saved.ok) return NextResponse.json({
    error: `Unable to import ${saved.kind}: session import / ${saved.code}`, code: saved.code,
  }, { status: agentErrorBody(saved.code).status });

  const { imported, notice } = saved;
  return NextResponse.json({
    success: true, ok: true, session_id: params.id, imported, skipped: imported.duplicates_skipped, notice,
  });
});
