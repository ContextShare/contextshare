import { authorizeConflict } from '@/lib/conflict-access';
import { NextResponse } from 'next/server';
import { resourceEndpoint } from '@/lib/ui-route';
import { validationError } from '@/lib/route-error';
import { conflictStatusSchema } from '@/lib/project-validations';
import { conflictJson, setConflictStatus } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

const consequence = 'Unable to update sync conflict';

/** Mark an open conflict reviewed: `resolved` (the kept value is right) or `dismissed`. */
export const PATCH = resourceEndpoint({
  consequence, authorize: authorizeConflict,
  moduleProcess: 'sync conflicts / status update', cause: 'internal error occurred', logCause: 'conflict update failed',
}, async (params, request, auth) => {
  const parsed = conflictStatusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError(consequence, 'sync conflicts / request validation', parsed.error.errors);
  const row = await setConflictStatus(params.id, parsed.data.status, `human:${auth.actor.userId}`);
  if (!row) return NextResponse.json({ error: `${consequence}: sync conflicts / status update - conflict not found or no longer open`, code: 'NOT_FOUND' }, { status: 404 });
  return NextResponse.json({ conflict: conflictJson(row) });
});
