import { and, eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { validationError } from '@/lib/route-error';
import { events, messages } from '@/lib/schema';
import { sessionRequest } from '@/lib/session-route';
import { humanEvent } from '@/lib/ui-event';
import { editMessageSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

/** A human can correct a recorded message. Agent writes remain append-only. */
export async function PATCH(
  request: NextRequest, { params }: { params: { id: string; messageId: string } },
) {
  const consequence = 'Unable to edit message';
  const { id: sessionId, messageId } = params;
  return sessionRequest(request, sessionId, {
    consequence, moduleProcess: 'session message correction / edit message update',
    cause: 'message lookup, content update, or audit event insert failed',
  }, async () => {
    const parsed = editMessageSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return validationError(consequence, 'session message correction / request validation',
      parsed.error.errors, 'content is required');

    const [existing] = await db.select({ id: messages.id, ordinal: messages.ordinal }).from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.sessionId, sessionId)));
    if (!existing) return NextResponse.json({
      error: `${consequence}: session message correction / message lookup - message not found in this session`, code: 'NOT_FOUND',
    }, { status: 404 });

    const { content } = parsed.data;
    await db.update(messages).set({ content }).where(eq(messages.id, existing.id));
    await db.insert(events).values(humanEvent({ sessionId }, 'message.edited', {
      message_id: existing.id, ordinal: existing.ordinal,
    }));
    return NextResponse.json({ success: true, id: existing.id, content });
  });
}
