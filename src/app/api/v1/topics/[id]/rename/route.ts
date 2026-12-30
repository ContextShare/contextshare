import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { authorizeTopic } from '@/lib/board-access';
import { db } from '@/lib/db';
import { validationError } from '@/lib/route-error';
import { events, topics } from '@/lib/schema';
import { humanEvent } from '@/lib/ui-event';
import { uiRequest } from '@/lib/ui-route';
import { renameTopicSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to rename topic';
  const { id } = params;
  return uiRequest(request, {
    access: actor => authorizeTopic(actor, id, consequence, true),
    consequence, moduleProcess: 'topic administration / rename topic update',
    cause: 'topic lookup, topic update, or audit event insert failed',
  }, async () => {
    const parsed = renameTopicSchema.safeParse(await request.json());
    if (!parsed.success) return validationError(consequence, 'topic administration / request validation', parsed.error.errors);

    const [existing] = await db.select().from(topics).where(eq(topics.id, id));
    if (!existing) return NextResponse.json({
      error: `${consequence}: topic administration / topic lookup - topic not found`, code: 'NOT_FOUND',
    }, { status: 404 });

    const { title } = parsed.data;
    await db.update(topics).set({ title, updatedAt: new Date() }).where(eq(topics.id, id));
    await db.insert(events).values(humanEvent({ topicId: id }, 'topic.renamed', {
      old_title: existing.title, new_title: title,
    }));
    return NextResponse.json({ success: true, id, title });
  });
}
