import { NextResponse, NextRequest } from 'next/server';
import { recordSession } from '@/lib/agent-recording-route';
import { dryRunIngest } from '@/lib/ingest';

export const dynamic = 'force-dynamic';

/**
 * Validate a fallback payload without storing it:
 * `POST /api/v1/agent/sessions/<id>/ingest-dry-run`. Returns what it would
 * import, or an actionable structured error. Nothing is written.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return recordSession(request, params.id, {
    consequence: 'Unable to validate fallback payload', operation: 'ingest dry-run',
    cause: 'token verification or payload validation failed', dryRun: true,
  }, async () => {
    const rawBody = await request.text().catch(() => '');
    const result = dryRunIngest(rawBody);

    if (!result.valid) {
      return NextResponse.json(
        {
          ok: false,
          valid: false,
          code: result.code,
          retryable: true,
          message: result.message,
          next_steps: result.next_steps,
        },
        { status: 422 },
      );
    }

    return NextResponse.json({
      ok: true,
      valid: true,
      would_import: result.would_import,
      warnings: result.warnings ?? [],
    });
  });
}
