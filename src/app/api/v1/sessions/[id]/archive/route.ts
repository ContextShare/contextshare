import { eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { events, sessions } from '@/lib/schema';
import { sessionNotFound, sessionEndpoint } from '@/lib/session-route';
import { humanEvent } from '@/lib/ui-event';

export const dynamic = 'force-dynamic';
const consequence = 'Unable to archive session';

export const POST = sessionEndpoint({
  consequence, moduleProcess: 'session administration / archive session update',
  cause: 'session lookup, archive update, or audit event insert failed',
}, async ({ id }) => {
  const [existing] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (!existing) return sessionNotFound(consequence);

  await db.update(sessions).set({ archived: true, updatedAt: new Date() }).where(eq(sessions.id, id));
  await db.insert(events).values(humanEvent({ sessionId: id }, 'session.archived', { title: existing.title }));
  return NextResponse.json({ success: true, id, archived: true });
});
