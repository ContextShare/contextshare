import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { MAX_CONTENT_CHARS } from '@/lib/agent-protocol';
import { db } from '@/lib/db';
import { validationError } from '@/lib/route-error';
import { events, messages } from '@/lib/schema';
import { sessionEndpoint } from '@/lib/session-route';
import { humanEvent } from '@/lib/ui-event';
import { editLongMessageSchema, editMessageSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';
const consequence = 'Unable to edit message';

/** A human can correct a recorded message. Agent writes remain append-only. */
export const PATCH = sessionEndpoint<{ id: string; messageId: string }>({
  consequence, moduleProcess: 'session message correction / edit message update',
  cause: 'message lookup, content update, or audit event insert failed',
}, async ({ id: sessionId, messageId }, request) => {
  const input = await request.json().catch(() => ({}));
  const ordinary = editMessageSchema.safeParse(input);
  const parsed = ordinary.success ? ordinary : editLongMessageSchema.safeParse(input);
  const validation = 'session message correction / request validation';
  if (!parsed.success) return validationError(consequence, validation, parsed.error.errors,
    parsed.error.issues[0].code === 'custom' ? parsed.error.issues[0].message : 'content is required');

  return db.transaction(async tx => {
    // A concurrent correction can shorten a long turn back to the ordinary limit.
    const [existing] = await tx.select({ id: messages.id, ordinal: messages.ordinal, content: messages.content })
      .from(messages).where(and(eq(messages.id, messageId), eq(messages.sessionId, sessionId))).for('update');
    if (!existing) return NextResponse.json({
      error: `${consequence}: session message correction / message lookup - message not found in this session`, code: 'NOT_FOUND',
    }, { status: 404 });
    if (!ordinary.success && existing.content.length <= MAX_CONTENT_CHARS) {
      return validationError(consequence, validation, ordinary.error.errors,
        `content exceeds ${MAX_CONTENT_CHARS.toLocaleString('en-US')} characters`);
    }

    const { content } = parsed.data;
    await tx.update(messages).set({ content }).where(eq(messages.id, existing.id));
    await tx.insert(events).values(humanEvent({ sessionId }, 'message.edited', {
      message_id: existing.id, ordinal: existing.ordinal,
    }));
    return NextResponse.json({ success: true, id: existing.id, content });
  });
});
