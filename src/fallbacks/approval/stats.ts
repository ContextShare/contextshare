import { sql } from 'drizzle-orm';
import type { LifecycleTx } from '@/lib/session-writer-lock';
import type { UiActor } from '@/lib/ui-auth';

export async function approvedTaskBridgePairs(_owner: string, _tx?: LifecycleTx) {
  return [] as { reader_task_id: string; source_task_id: string }[];
}
export const sessionsWithDecisions = (_owner: string) => sql`false`;
export async function decisionWaitsBySession(_actor: UiActor, _cookie: string, _ids: readonly string[], _tx?: LifecycleTx) {
  return new Map<string, { start_ms: number; end_ms: number }[]>();
}
