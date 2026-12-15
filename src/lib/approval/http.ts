import { NextResponse } from 'next/server';
import { boundedText } from '../bounded-body';
import { LifecycleError } from '../session-writer-lock';
import { ApprovalError } from './component';

export const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, {status, headers: {'Cache-Control':'private, no-store'}});

// Keep obvious credentials out of version history even for nonstandard clients.
// An unpaired UTF-16 surrogate or NUL cannot round-trip through PostgreSQL JSONB.
const unsafe = /[\u0000\uD800-\uDFFF]|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+[^\s]{6,}|\b(?:pcp[icbs]?_|gh[pousr]_|github_pat_|sk-)[\w-]{16,}|\b(?:password|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*\S{6,}|:\/\/[^\s/]+:[^\s/]+@/iu;

export async function readBody(request: Request) {
  const body = await boundedText(request, 65536).then(raw => JSON.parse(raw, (_, value) => {
    if (typeof value === 'string' && unsafe.test(value)) throw new Error('UNSAFE_TEXT');
    return value;
  })).catch(() => null);
  if (!body) throw new ApprovalError('INVALID_REQUEST', 400);
  return body;
}

export function failure(error: unknown) {
  if (error instanceof ApprovalError || error instanceof LifecycleError)
    return reply({code:error.code,error:error.message},error.status);
  // Database exceptions may contain the question or credential-bearing SQL parameters.
  console.error('Unable to process decision: Approval / database transaction failed',
    error instanceof Error ? error.name : 'unknown');
  return reply({code:'INTERNAL_ERROR',error:'Unable to process decision: Approval / storage unavailable.'},500);
}
