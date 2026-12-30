import { authorizeConflict } from '@/lib/conflict-access';
import { NextResponse } from 'next/server';
import { resourceEndpoint } from '@/lib/ui-route';
import { mergeTaskJson, requestMergeTask } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

/**
 * "AI merge suggestion": store a pending merge task holding both versions for
 * an agent to resolve later (GET /api/v1/manager/merge-tasks). PCP never calls
 * a model. Idempotent per conflict.
 */
export const POST = resourceEndpoint({
  consequence: 'Unable to request AI merge', authorize: authorizeConflict,
  moduleProcess: 'sync conflicts / merge request', cause: 'internal error occurred', logCause: 'merge task insert failed',
}, async (params, _request, auth) => {
  const outcome = await requestMergeTask(params.id, `human:${auth.actor.userId}`);
  if (!outcome.ok) return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
  return NextResponse.json({ merge_task: mergeTaskJson(outcome.task), created: outcome.created }, { status: outcome.created ? 201 : 200 });
});
