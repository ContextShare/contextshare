import { authorizeTaskReferences } from '@/lib/board-access';
import { authorizeTaskWrite } from '@/lib/board-access';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateUi, authErrorResponse, providerSignInRequired } from '@/lib/ui-auth';
import { logError } from '@/lib/logging';
import { deleteTask, TaskDescriptionConflict, TaskError, updateTask } from '@/lib/task-store';
import { taskDetail } from '@/lib/task-views';
import { updateTaskSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** One task with its sessions and bound resources. */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to load task';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const detail = await taskDetail(auth.actor, params.id);
    if (!detail) return NextResponse.json({ error: `${consequence}: task administration / task lookup - task not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    logError({ consequence, moduleProcess: 'task administration / load task', cause: 'task query failed', error });
    return NextResponse.json({ error: `${consequence}: task administration / load task - internal error occurred`, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

/** Edit task fields (title, category, parent, completed, priority, turns, ddl, position). */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to update task';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeTaskWrite(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const parsed = updateTaskSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: `${consequence}: task administration / request validation - invalid request body`, code: 'VALIDATION_ERROR', details: parsed.error.errors }, { status: 400 });
    }
    // Reparenting changes inherited context grants. Moving a task also moves
    // its attached sessions across folder-scoped credential boundaries.
    if (auth.method === 'recovery' && (parsed.data.topic_id !== undefined || parsed.data.parent_id !== undefined)) {
      return authErrorResponse(providerSignInRequired());
    }
    const refError = await authorizeTaskReferences(auth.actor, parsed.data, consequence);
    if (refError) return authErrorResponse(refError);
    const body = parsed.data;
    const task = await updateTask(params.id, {
      title: body.title,
      description: body.description,
      expectedDescription: body.expected_description,
      topicId: body.topic_id,
      parentId: body.parent_id,
      completed: body.completed,
      priority: body.priority,
      expectedTurns: body.expected_turns,
      dueAt: body.due_at,
      position: body.position,
    }, auth.actor);
    if (!task) return NextResponse.json({ error: `${consequence}: task administration / task lookup - task not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, id: task.id });
  } catch (error) {
    if (error instanceof TaskDescriptionConflict) {
      return NextResponse.json({
        code: 'TASK_DESCRIPTION_CONFLICT', error: `${consequence} because the ${error.message}.`,
        current_description: error.current,
      }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (error instanceof TaskError) {
      return NextResponse.json({ error: `${consequence}: ${error.message}`, code: 'INVALID_TASK_REFERENCE' }, { status: error.status });
    }
    logError({ consequence, moduleProcess: 'task administration / update task', cause: 'task update failed', error });
    return NextResponse.json({ error: `${consequence}: task administration / update task - internal error occurred`, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

/** Delete a task; only allowed when it has no subtasks. */
export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to delete task';
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const denied = await authorizeTaskWrite(auth.actor, params.id, consequence);
    if (denied) return authErrorResponse(denied);
    const task = await deleteTask(params.id, `human:${auth.actor.userId}`);
    if (!task) return NextResponse.json({ error: `${consequence}: task administration / task lookup - task not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, id: task.id });
  } catch (error) {
    if (error instanceof TaskError) {
      return NextResponse.json({ error: `${consequence}: ${error.message}`, code: 'TASK_NOT_EMPTY' }, { status: error.status });
    }
    logError({ consequence, moduleProcess: 'task administration / delete task', cause: 'task delete failed', error });
    return NextResponse.json({ error: `${consequence}: task administration / delete task - internal error occurred`, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}
