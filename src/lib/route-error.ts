import { NextResponse } from 'next/server';
import { diagnosticMessage, logError } from './logging';

/** Only static, public diagnostics go to the client. The thrown error stays in the log. */
export function routeFailure(
  error: unknown, consequence: string, moduleProcess: string, publicCause: string, logCause = publicCause,
) {
  logError({ consequence, moduleProcess, cause: logCause, error });
  const message = diagnosticMessage({ consequence, moduleProcess, cause: publicCause });
  return NextResponse.json({ error: message, code: 'INTERNAL_ERROR' }, { status: 500 });
}
