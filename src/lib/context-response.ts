import { NextResponse } from 'next/server';
import { receiptHeader } from './context-retrieval';
import { LifecycleError } from './session-writer-lock';
import { logError } from './logging';

export function contextJson(value: unknown, status = 200) {
  return NextResponse.json(value, {status, headers:{'Cache-Control':'no-store',...receiptHeader(value)}});
}
export function contextError(error: unknown) {
  if(error instanceof LifecycleError) return contextJson({code:error.code,error:error.message},error.status);
  logError({consequence:'Unable to read shared context',moduleProcess:'task context / request',cause:'context operation failed',error});
  return contextJson({code:'CONTEXT_FAILED',error:'Unable to read shared context: task context / request - internal operation failed'},500);
}
