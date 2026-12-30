import { authorizeConflict } from '@/lib/conflict-access';
import { NextRequest, NextResponse } from 'next/server';
import { uiRequest } from '@/lib/ui-route';
import { validationError } from '@/lib/route-error';
import { conflictStatusSchema } from '@/lib/project-validations';
import { conflictJson, setConflictStatus } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

/** Mark an open conflict reviewed: `resolved` (the kept value is right) or `dismissed`. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to update sync conflict';
  return uiRequest(request, {
    consequence, access: actor => authorizeConflict(actor, params.id, consequence),
    moduleProcess: 'sync conflicts / status update', cause: 'internal error occurred', logCause: 'conflict update failed',
  }, async auth => {
    const parsed = conflictStatusSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError(consequence, 'sync conflicts / request validation', parsed.error.errors);
    const row = await setConflictStatus(params.id, parsed.data.status, `human:${auth.actor.userId}`);
    if (!row) return NextResponse.json({ error: `${consequence}: sync conflicts / status update - conflict not found or no longer open`, code: 'NOT_FOUND' }, { status: 404 });
    return NextResponse.json({ conflict: conflictJson(row) });
  });
}
