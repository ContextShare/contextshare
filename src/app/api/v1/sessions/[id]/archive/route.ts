import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { events, sessions } from '@/lib/schema';
import { sessionRequest } from '@/lib/session-route';
import { humanEvent } from '@/lib/ui-event';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params: { id } }: { params: { id: string } }) {
  const consequence = 'Unable to archive session';
  return sessionRequest(request, id, {
    consequence, moduleProcess: 'session administration / archive session update',
    cause: 'session lookup, archive update, or audit event insert failed',
  }, async () => {
    const [existing] = await db.select().from(sessions).where(eq(sessions.id, id));
    if (!existing) return NextResponse.json({
      error: `${consequence}: session administration / session lookup - session not found`, code: 'NOT_FOUND',
    }, { status: 404 });

    await db.update(sessions).set({ archived: true, updatedAt: new Date() }).where(eq(sessions.id, id));
    await db.insert(events).values(humanEvent({ sessionId: id }, 'session.archived', { title: existing.title }));
    return NextResponse.json({ success: true, id, archived: true });
  });
}
