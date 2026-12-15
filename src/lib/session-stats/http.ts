import { NextResponse } from 'next/server';
import { LifecycleError } from '../session-writer-lock';

export function statsReply(body: unknown, status = 200) {
  return NextResponse.json(body, {status, headers: {'Cache-Control': 'private, no-store'}});
}

export function statsError(code: string, status: number) {
  return statsReply({code, error: `Unable to access session statistics: ${code}`}, status);
}

export function statsFailure(error: unknown) {
  // Request data, raw driver errors and credential details stay out of replies.
  if (error instanceof LifecycleError) return statsError(error.code, error.status);
  return statsError('INTERNAL_ERROR', 500);
}
