import { createId } from './auth';

type Target = { sessionId?: string | null; topicId?: string | null };

// Callers insert the row on the same database or transaction as the change.
export function humanEvent(target: Target, action: string, detailsJson: Record<string, unknown>, createdAt = new Date()) {
  return { id: createId('evt'), ...target, action, actor: 'human', detailsJson, createdAt };
}
