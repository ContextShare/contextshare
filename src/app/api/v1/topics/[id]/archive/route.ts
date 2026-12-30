import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { authorizeTopic } from '@/lib/board-access';
import { db } from '@/lib/db';
import { logError } from '@/lib/logging';
import { events, messages, sessions, topics } from '@/lib/schema';
import { humanEvent } from '@/lib/ui-event';
import { uiRequest } from '@/lib/ui-route';

export const dynamic = 'force-dynamic';

type Context = { params: { id: string } };

function withOwnedTopic(
  request: NextRequest, id: string, operation: 'archive' | 'delete',
  handle: (title: string) => Promise<NextResponse>,
) {
  const consequence = `Unable to ${operation} topic`;
  const moduleProcess = 'topic administration / ' + (operation === 'archive' ? 'archive topic update' : 'permanent delete');
  return uiRequest(request, {
    consequence, access: actor => authorizeTopic(actor, id, consequence, true),
    failure(error) {
      const cause = operation === 'archive'
        ? 'topic lookup, archive update, or audit event insert failed'
        : 'topic lookup, session reassignment, or topic deletion failed';
      logError({ consequence, moduleProcess, cause, error });
      return NextResponse.json({ error: `${consequence}: ${moduleProcess}`, code: 'INTERNAL_ERROR' }, { status: 500 });
    },
  }, async () => {
    const [existing] = await db.select().from(topics).where(eq(topics.id, id));
    if (!existing) return NextResponse.json({
      error: `${consequence}: topic administration / topic lookup - topic not found`, code: 'NOT_FOUND',
    }, { status: 404 });
    return handle(existing.title);
  });
}

export async function POST(request: NextRequest, { params: { id } }: Context) {
  return withOwnedTopic(request, id, 'archive', async title => {
    // Only an explicit false restores a topic from Trash.
    const body = await request.json().catch(() => ({}));
    const archived = body.archived !== false;
    await db.update(topics).set({ archived, updatedAt: new Date() }).where(eq(topics.id, id));
    await db.insert(events).values(humanEvent({ topicId: id }, archived ? 'topic.archived' : 'topic.restored', { title }));
    return NextResponse.json({ success: true, id, archived });
  });
}

export async function DELETE(request: NextRequest, { params: { id } }: Context) {
  return withOwnedTopic(request, id, 'delete', async title => {
    // Move sessions to Uncategorized and clear the other foreign keys before deleting.
    await db.transaction(async tx => {
      await tx.update(sessions).set({ topicId: null, updatedAt: new Date() }).where(eq(sessions.topicId, id));
      await tx.update(messages).set({ topicId: null }).where(eq(messages.topicId, id));
      await tx.update(events).set({ topicId: null }).where(eq(events.topicId, id));
      await tx.delete(topics).where(eq(topics.id, id));
      await tx.insert(events).values(humanEvent({ topicId: null }, 'topic.deleted', { topic_id: id, title }));
    });
    return NextResponse.json({ success: true, id, deleted: true });
  });
}
