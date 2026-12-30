import { authorizeTaskReferences } from '@/lib/board-access';
import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/ui-auth';
import { taskJson, taskRequest } from '@/lib/task-route';
import { createTask } from '@/lib/task-store';
import { listBoard } from '@/lib/task-views';
import { createTaskSchema } from '@/lib/task-validations';
import { TASK_SORT_KEYS, type SortDir, type TaskSortKey } from '@/lib/task-types';

export const dynamic = 'force-dynamic';

const SORTS = new Set<string>(TASK_SORT_KEYS);
const DIRS = new Set<string>(['asc', 'desc']);

/** The sprint board: board name, categories, projects and the sorted task list. */
export async function GET(request: NextRequest) {
  return taskRequest(request, {
    access: 'board', consequence: 'Unable to list tasks',
    operation: 'list board', cause: 'board query failed',
  }, async ({ auth }) => {
    const q = request.nextUrl.searchParams;
    const sortRaw = q.get('sort') || 'updated';
    const dirRaw = q.get('dir') || undefined;
    const sort = SORTS.has(sortRaw) ? (sortRaw as TaskSortKey) : 'updated';
    const dir = dirRaw && DIRS.has(dirRaw) ? (dirRaw as SortDir) : undefined;

    return NextResponse.json(await listBoard(auth.actor, sort, dir));
  });
}

/** Create a task, optionally under a category or as a subtask. */
export async function POST(request: NextRequest) {
  return taskJson(request, {
    access: 'board', consequence: 'Unable to create task', taskError: 'reference',
    operation: 'create task', cause: 'task insert failed',
  }, createTaskSchema, async ({ auth, consequence, human }, body) => {
    const refError = await authorizeTaskReferences(auth.actor, body, consequence);
    if (refError) return authErrorResponse(refError);
    const task = await createTask(
      {
        ownerUserId: auth.actor.kind === 'user' ? auth.actor.userId : undefined,
        title: body.title,
        description: body.description,
        topicId: body.topic_id,
        parentId: body.parent_id,
        priority: body.priority,
        expectedTurns: body.expected_turns,
        dueAt: body.due_at,
        projectIds: body.project_ids,
        primaryProjectId: body.primary_project_id,
      },
      human,
    );
    return NextResponse.json({ success: true, id: task.id, title: task.title, topic_id: task.topicId, parent_id: task.parentId }, { status: 201 });
  });
}
