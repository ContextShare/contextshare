import { NextResponse } from 'next/server';
import { sessionEndpoint } from '@/lib/session-route';
import { boundedText } from '@/lib/bounded-body';
import { maxImportedBytes } from '@/lib/imported-text';
import { MAX_DOCUMENT_BYTES, parseSessionDocument } from '@/lib/session-document';
import { DocumentImportError, exportSessionDocument, importSessionDocument } from '@/lib/session-document-store';
import { logError } from '@/lib/logging';

export const dynamic = 'force-dynamic';
const exportConsequence = 'Unable to export JSON';
const importConsequence = 'Unable to import JSON';

export const GET = sessionEndpoint({
  consequence: exportConsequence,
  failure(error) {
    logError({ consequence: exportConsequence, moduleProcess: 'session document / export', cause: 'session document query failed', error });
    return NextResponse.json({ error: 'Unable to export JSON: session document / export - database query failed' }, { status: 500 });
  },
}, async params => {
  const document = await exportSessionDocument(params.id);
  if (!document) return NextResponse.json({ error: 'Unable to export JSON: session document / lookup - session not found' }, { status: 404 });
  const content = JSON.stringify(document, null, 2);
  if (Buffer.byteLength(content) > MAX_DOCUMENT_BYTES || !parseSessionDocument(document).success) {
    return NextResponse.json({ error: `Unable to export JSON: session document / size validation - session exceeds the supported document limits (20 MiB, 10,000 messages, ${maxImportedBytes / 1024} KiB of UTF-8 text per message)` }, { status: 413 });
  }
  return new NextResponse(content, { headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="pcp-session-${params.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json"`,
    'Cache-Control': 'private, no-store',
  } });
});

export const POST = sessionEndpoint({
  consequence: importConsequence,
  failure(error) {
    if (error instanceof DocumentImportError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    logError({ consequence: importConsequence, moduleProcess: 'session document / import', cause: 'document transaction failed', error });
    return NextResponse.json({ error: 'Unable to import JSON: session document / import - database transaction failed; no changes were saved' }, { status: 500 });
  },
}, async (params, request, { actor }) => {
  let input: unknown;
  try { input = JSON.parse(await boundedText(request, MAX_DOCUMENT_BYTES)); }
  catch (error) {
    const tooLarge = error instanceof Error && error.message === 'BODY_TOO_LARGE';
    return NextResponse.json({ error: `Unable to import JSON: session document / file parsing - ${tooLarge ? 'file exceeds 20 MiB' : 'file is not valid JSON'}` }, { status: tooLarge ? 413 : 400 });
  }
  const parsed = parseSessionDocument(input);
  if (!parsed.success) return NextResponse.json({
    error: 'Unable to import JSON: session document / schema validation - expected sid, title, summary and messages with unique ordinals, supported roles and text content',
    details: parsed.error.issues,
  }, { status: 422 });
  const result = await importSessionDocument(params.id, parsed.data, `human:${actor.userId}`);
  return NextResponse.json({ success: true, session_id: params.id, ...result });
});
