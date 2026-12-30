import { createId } from './auth';

type Target = { topicId: string | null } | { sessionId: string; topicId?: string | null };

// Callers insert the row on the same database or transaction as the change.
export function humanEvent(target: Target, action: string, detailsJson: Record<string, unknown>) {
  return { id: createId('evt'), ...target, action, actor: 'human', detailsJson, createdAt: new Date() };
}
