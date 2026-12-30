import { NextRequest, NextResponse } from 'next/server';
import { projectWrite } from '@/lib/project-access';
import { completeMergeSchema } from '@/lib/project-validations';
import { completeMergeTask, mergeTaskJson } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

/** An agent posts its merged value; PCP applies it and resolves the conflict. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return projectWrite(request, {
    consequence: 'Unable to complete merge task', area: 'merge tasks', operation: 'complete',
    cause: 'merged value write failed',
  }, completeMergeSchema, async (body, actor) => {
    const outcome = await completeMergeTask(params.id, body.value, actor);
    if (!outcome.ok) return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
    return NextResponse.json({ merge_task: mergeTaskJson(outcome.task), applied: outcome.applied });
  });
}
