import { NextResponse, type NextRequest } from 'next/server';
import type { ZodType } from 'zod';
import { authorizeTaskWrite } from './board-access';
import { routeFailure } from './route-error';
import { TaskDescriptionConflict, TaskError } from './task-store';
import { authenticateUi, authErrorResponse, type UiAuthResult } from './ui-auth';

type Action = {
  access: 'board' | { edit: string };
  consequence: string;
  operation: string;
  cause: string;
  taskError?: 'reference' | 'update' | 'delete';
};
type Context = {
  auth: Extract<UiAuthResult, { success: true }>;
  consequence: string;
  human: string;
};

/** The original request carries the method, URL and CSRF token used by recovery checks. */
export async function taskRequest(request: NextRequest, action: Action, handle: (context: Context) => Promise<NextResponse>) {
  const { access, consequence, operation, cause, taskError } = action;
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    if (access !== 'board') {
      const denied = await authorizeTaskWrite(auth.actor, access.edit, consequence);
      if (denied) return authErrorResponse(denied);
    }
    return await handle({ auth, consequence, human: `human:${auth.actor.userId}` });
  } catch (error) {
    if (taskError === 'update' && error instanceof TaskDescriptionConflict) {
      return NextResponse.json({
        code: 'TASK_DESCRIPTION_CONFLICT', error: `${consequence} because the ${error.message}.`,
        current_description: error.current,
      }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (taskError && error instanceof TaskError) {
      const code = taskError === 'delete' ? 'TASK_NOT_EMPTY' : 'INVALID_TASK_REFERENCE';
      return NextResponse.json({ error: `${consequence}: ${error.message}`, code }, { status: error.status });
    }
    return routeFailure(error, consequence, `task administration / ${operation}`, 'internal error occurred', cause);
  }
}

export function taskJson<T>(
  request: NextRequest, action: Action, schema: ZodType<T>,
  handle: (context: Context, body: T) => Promise<NextResponse>,
) {
  return taskRequest(request, action, async context => {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({
      error: `${context.consequence}: task administration / request validation - invalid request body`,
      code: 'VALIDATION_ERROR', details: parsed.error.errors,
    }, { status: 400 });
    return handle(context, parsed.data);
  });
}
