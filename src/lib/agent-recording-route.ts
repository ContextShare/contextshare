import { NextResponse, type NextRequest } from 'next/server';
import type { ZodType } from 'zod';
import { agentErrorBody, mapAuthFailure } from './agent-errors';
import { logError } from './logging';
import { verifySessionToken } from './middleware';

type RecordingToken = Extract<Awaited<ReturnType<typeof verifySessionToken>>, { success: true }>;
type Operation = { consequence: string; operation: string; cause: string; dryRun?: boolean };

export function recordingFailure(code: string, extra?: { reason?: string; details?: unknown }, next_steps?: string[]) {
  const { status, body } = agentErrorBody(code, { next_steps });
  return NextResponse.json({ ...body, ...extra }, { status });
}

/** Authenticate the requested session before reading a body, including for dry runs. */
export function recordSession(
  operation: Operation,
  handle: (id: string, request: NextRequest, token: RecordingToken) => Promise<NextResponse>,
) {
  return async (request: NextRequest, { params: { id } }: { params: { id: string } }) => {
    try {
      const token = await verifySessionToken(request, id);
      if ('error' in token) {
        const { status, body } = mapAuthFailure(token);
        return NextResponse.json(body, { status });
      }
      return await handle(id, request, token);
    } catch (error) {
      const { consequence, operation: name, cause, dryRun } = operation;
      logError({ consequence, moduleProcess: `agent session recording / ${name}`, cause, error });
      if (dryRun) return NextResponse.json({
        ok: false, valid: false, code: 'INTERNAL_ERROR', retryable: true, message: 'Internal error during dry-run validation.',
      }, { status: 500 });
      return recordingFailure('INTERNAL_ERROR');
    }
  };
}

/** Strict JSON recording endpoints share validation and the store's result envelope. */
export function recordJson<T>(
  operation: Operation & { schema: ZodType<T>; nextSteps: string[] },
  save: (sessionId: string, body: T, token: RecordingToken) => Promise<{ ok: true } | { ok: false; code: string }>,
) {
  return recordSession(operation, async (id, request, token) => {
    const parsed = operation.schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return recordingFailure('VALIDATION_ERROR', { details: parsed.error.errors }, operation.nextSteps);
    const result = await save(id, parsed.data, token);
    return result.ok ? NextResponse.json(result) : recordingFailure(result.code);
  });
}
