import { visibleConflictsFilter } from '@/lib/conflict-access';
import { NextRequest, NextResponse } from 'next/server';
import { uiRequest } from '@/lib/ui-route';
import { conflictJson, listConflicts } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

/** Sync conflicts flagged for review (admin). `?status=open|resolved|dismissed`. */
export async function GET(request: NextRequest) {
  const consequence = 'Unable to list sync conflicts';
  return uiRequest(request, {
    consequence, access: 'signed-in',
    moduleProcess: 'sync conflicts / list', cause: 'internal error occurred', logCause: 'conflict query failed',
  }, async auth => {
    const status = request.nextUrl.searchParams.get('status') || 'open';
    if (!['open', 'resolved', 'dismissed'].includes(status)) {
      return NextResponse.json({ error: `${consequence}: sync conflicts / query validation - status must be open, resolved or dismissed`, code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    const rows = await listConflicts({ status, visibility: visibleConflictsFilter(auth.actor) });
    return NextResponse.json({ conflicts: rows.map(conflictJson) });
  });
}
