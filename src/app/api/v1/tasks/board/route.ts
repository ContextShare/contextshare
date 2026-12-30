import { NextRequest, NextResponse } from 'next/server';
import { taskJson, taskRequest } from '@/lib/task-route';
import { boardIdFor, ensureBoard, setBoardName } from '@/lib/task-store';
import { boardNameSchema } from '@/lib/task-validations';

export const dynamic = 'force-dynamic';

/** The single board's name. */
export async function GET(request: NextRequest) {
  return taskRequest(request, {
    access: 'board', consequence: 'Unable to read board',
    operation: 'read board', cause: 'board query failed',
  }, async ({ auth }) => {
    const board = await ensureBoard(boardIdFor(auth.actor));
    return NextResponse.json({ board: { id: board.id, name: board.name } });
  });
}

/** Rename the board. */
export async function PATCH(request: NextRequest) {
  return taskJson(request, {
    access: 'board', consequence: 'Unable to rename board',
    operation: 'rename board', cause: 'board update failed',
  }, boardNameSchema, async ({ auth, human }, body) => {
    const board = await setBoardName(boardIdFor(auth.actor), body.name, human);
    return NextResponse.json({ board: { id: board.id, name: board.name } });
  });
}
