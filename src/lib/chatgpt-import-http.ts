import { NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from './bounded-body';
import { logError } from './logging';

export class ImportFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function importResponse(data: object, status = 200) {
  return NextResponse.json(data, {status, headers:{'Cache-Control':'private, no-store'}});
}

export function importError(cause: unknown) {
  if (cause instanceof ImportFailure) {
    return importResponse({code:cause.code, error:cause.message}, cause.status);
  }
  // Database exceptions can include parameter values from the transcript.
  logError({consequence:'Unable to process ChatGPT import', moduleProcess:'ChatGPT import',
    cause:'Storage operation failed'});
  return importResponse({code:'INTERNAL_ERROR', error:'Unable to complete the ChatGPT import request.'}, 500);
}

export const uuid = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i).toLowerCase();
export const label = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(s=>!/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s));

export async function readImportBody<T extends z.ZodTypeAny>(request: Request, schema: T, limit = 4096): Promise<z.output<T>> {
  const invalid = new ImportFailure(400, 'INVALID_REQUEST', 'Check the ChatGPT import request format.');
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid;
  const tooLarge = new ImportFailure(413, 'BODY_TOO_LARGE', 'The import request exceeds the size limit.');
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge;
  try {
    const parsed = schema.safeParse(JSON.parse(await boundedText(request, limit, {strictUtf8:true})));
    if (parsed.success) return parsed.data;
  } catch (error) {
    if (error instanceof Error && error.message === 'BODY_TOO_LARGE') throw tooLarge;
  }
  throw invalid;
}
