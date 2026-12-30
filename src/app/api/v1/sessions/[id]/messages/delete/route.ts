import { and, eq, inArray } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { validationError } from '@/lib/route-error';
import { events, messages } from '@/lib/schema';
import { sessionRequest } from '@/lib/session-route';
import { humanEvent } from '@/lib/ui-event';
import { deleteMessagesSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

/** Bulk corrections leave gaps in the ordinals. New appends continue at max(ordinal) + 1. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to delete messages';
  const sessionId = params.id;
  return sessionRequest(request, sessionId, {
    consequence, moduleProcess: 'session message correction / bulk delete transaction',
    cause: 'ownership lookup, delete, or audit event insert failed',
  }, async () => {
    const parsed = deleteMessagesSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return validationError(consequence, 'session message correction / request validation',
      parsed.error.errors, 'message_ids is required');

    const scope = eq(messages.sessionId, sessionId);
    const owned = await db.select({ id: messages.id }).from(messages)
      .where(and(scope, inArray(messages.id, parsed.data.message_ids)));
    const ids = owned.map(row => row.id);
    if (!ids.length) return NextResponse.json({ success: true, deleted: 0 });

    await db.delete(messages).where(and(scope, inArray(messages.id, ids)));
    await db.insert(events).values(humanEvent({ sessionId }, 'message.deleted', {
      deleted_count: ids.length, message_ids: ids,
    }));
    return NextResponse.json({ success: true, deleted: ids.length });
  });
}
