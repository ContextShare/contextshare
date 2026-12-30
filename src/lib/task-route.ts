import { NextResponse, type NextRequest } from 'next/server';
import type { ZodType } from 'zod';
import { authorizeTaskWrite } from './board-access';
import { validationError } from './route-error';
import { TaskDescriptionConflict, TaskError } from './task-store';
import { uiRequest, type UiHandler } from './ui-route';

type Action = {
  access: 'board' | { edit: string };
  consequence: string;
  operation: string;
  cause: string;
  taskError?: 'reference' | 'update' | 'delete';
};
type Context = {
  auth: Parameters<UiHandler>[0];
  consequence: string;
  human: string;
};

export function taskRequest(request: NextRequest, action: Action, handle: (context: Context) => Promise<NextResponse>) {
  const { access, consequence, operation, cause, taskError } = action;
  return uiRequest(request, {
    access: access === 'board' ? 'signed-in' : actor => authorizeTaskWrite(actor, access.edit, consequence),
    consequence, moduleProcess: `task administration / ${operation}`, cause: 'internal error occurred', logCause: cause,
    onError(error) {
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
    },
  }, auth => handle({ auth, consequence, human: `human:${auth.actor.userId}` }));
}

export function taskJson<T>(
  request: NextRequest, action: Action, schema: ZodType<T>,
  handle: (context: Context, body: T) => Promise<NextResponse>,
) {
  return taskRequest(request, action, async context => {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(context.consequence, 'task administration / request validation', parsed.error.errors);
    return handle(context, parsed.data);
  });
}
