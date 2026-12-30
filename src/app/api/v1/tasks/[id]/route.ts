import { authorizeTaskReferences } from '@/lib/board-access';
import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse, providerSignInRequired } from '@/lib/ui-auth';
import { taskJson, taskRequest } from '@/lib/task-route';
import { deleteTask, updateTask } from '@/lib/task-store';
import { taskDetail } from '@/lib/task-views';
import { updateTaskSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** One task with its sessions and bound resources. */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  return taskRequest(request, {
    access: 'board', consequence: 'Unable to load task',
    operation: 'load task', cause: 'task query failed',
  }, async ({ auth, consequence }) => {
    const detail = await taskDetail(auth.actor, params.id);
    if (!detail) return NextResponse.json({ error: `${consequence}: task administration / task lookup - task not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json(detail, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}

/** Edit task fields (title, category, parent, completed, priority, turns, ddl, position). */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  return taskJson(request, {
    access: { edit: params.id }, consequence: 'Unable to update task', taskError: 'update',
    operation: 'update task', cause: 'task update failed',
  }, updateTaskSchema, async ({ auth, consequence }, body) => {
    // Reparenting changes inherited context grants. Moving a task also moves
    // its attached sessions across folder-scoped credential boundaries.
    if (auth.method === 'recovery' && (body.topic_id !== undefined || body.parent_id !== undefined)) {
      return authErrorResponse(providerSignInRequired());
    }
    const refError = await authorizeTaskReferences(auth.actor, body, consequence);
    if (refError) return authErrorResponse(refError);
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
  });
}

/** Delete a task; only allowed when it has no subtasks. */
export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  return taskRequest(request, {
    access: { edit: params.id }, consequence: 'Unable to delete task', taskError: 'delete',
    operation: 'delete task', cause: 'task delete failed',
  }, async ({ consequence, human }) => {
    const task = await deleteTask(params.id, human);
    if (!task) return NextResponse.json({ error: `${consequence}: task administration / task lookup - task not found`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ success: true, id: task.id });
  });
}
