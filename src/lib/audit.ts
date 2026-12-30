import { createId } from './auth';
import type { db } from './db';
import { events } from './schema';

/** Use the caller's transaction and operation timestamp, or stamp a new event after generating its ID. */
export async function audit(
  writer: Pick<typeof db, 'insert'>, action: string, actor: string,
  detailsJson: Record<string, unknown>, createdAt: Date | undefined,
  target?: Pick<typeof events.$inferInsert, 'sessionId' | 'topicId'>,
) {
  await writer.insert(events).values({
    id: createId('evt'), ...target, action, actor, detailsJson, createdAt: createdAt ?? new Date(),
  });
}
