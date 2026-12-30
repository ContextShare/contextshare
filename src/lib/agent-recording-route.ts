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
export async function recordSession(
  request: NextRequest, id: string, operation: Operation,
  handle: (token: RecordingToken) => Promise<NextResponse>,
) {
  try {
    const token = await verifySessionToken(request, id);
    if ('error' in token) {
      const { status, body } = mapAuthFailure(token);
      return NextResponse.json(body, { status });
    }
    return await handle(token);
  } catch (error) {
    const { consequence, operation: name, cause, dryRun } = operation;
    logError({ consequence, moduleProcess: `agent session recording / ${name}`, cause, error });
    if (dryRun) return NextResponse.json({
      ok: false, valid: false, code: 'INTERNAL_ERROR', retryable: true, message: 'Internal error during dry-run validation.',
    }, { status: 500 });
    return recordingFailure('INTERNAL_ERROR');
  }
}

/** Strict JSON recording endpoints share validation and the store's result envelope. */
export function recordJson<T>(
  request: NextRequest, id: string, operation: Operation & { schema: ZodType<T>; nextSteps: string[] },
  save: (body: T, token: RecordingToken) => Promise<{ ok: true } | { ok: false; code: string }>,
) {
  return recordSession(request, id, operation, async token => {
    const parsed = operation.schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return recordingFailure('VALIDATION_ERROR', { details: parsed.error.errors }, operation.nextSteps);
    const result = await save(parsed.data, token);
    return result.ok ? NextResponse.json(result) : recordingFailure(result.code);
  });
}
