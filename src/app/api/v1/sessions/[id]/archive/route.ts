import { NextResponse, NextRequest } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { authorizeSession } from '@/lib/session-access';
import { db } from '@/lib/db';
import { sessions } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { routeFailure } from '@/lib/route-error';
import { eq, sql } from 'drizzle-orm';

export const dynamic = 'force-dynamic';




export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);
    const denied = await authorizeSession(authResult.actor, params.id, 'Unable to archive session');
    if (denied) return authErrorResponse(denied);

    const [existing] = await db.select().from(sessions).where(eq(sessions.id, params.id));
    
    if (!existing) {
      return NextResponse.json(
        { error: 'Unable to archive session: session administration / session lookup - session not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    await db.update(sessions).set({ archived: true, updatedAt: new Date() }).where(eq(sessions.id, params.id));

    const { events } = await import('@/lib/schema');
    await db.insert(events).values({
      id: createId('evt'),
      sessionId: params.id,
      action: 'session.archived',
      actor: 'human',
      detailsJson: { title: existing.title },
      createdAt: new Date()
    });

    return NextResponse.json({ success: true, id: params.id, archived: true });
  } catch (error) {
    return routeFailure(error, 'Unable to archive session', 'session administration / archive session update',
      'session lookup, archive update, or audit event insert failed');
  }
}
