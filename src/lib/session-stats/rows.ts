import type { sessionStats } from '../schema';
import { statsEvent, type StatsEvent } from './contract';

type Row = typeof sessionStats.$inferSelect;

export function statsRow(sessionId: string, messageId: string, e: StatsEvent): Row {
  return {
    sessionId, messageId, messageKey: e.message_key, eventKey: e.key,
    kind: e.kind, state: e.state, sequence: e.sequence,
    roundKey: e.round_key ?? null, tool: e.tool ?? null, action: e.action ?? null,
    startMs: e.start_ms ?? null, endMs: e.end_ms ?? null, durationMs: e.duration_ms ?? null,
    inputTokens: e.usage?.input ?? null, outputTokens: e.usage?.output ?? null,
    cachedTokens: e.usage?.cached ?? null, reasoningTokens: e.usage?.reasoning ?? null,
    totalTokens: e.usage?.total ?? null,
  };
}

function present(fields: Record<string, string | number | null>) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
}

export function recordedEvent(row: Row): StatsEvent {
  const usage = present({
    input: row.inputTokens, output: row.outputTokens,
    cached: row.cachedTokens, reasoning: row.reasoningTokens, total: row.totalTokens,
  });
  return statsEvent.parse({
    key: row.eventKey, message_key: row.messageKey, kind: row.kind, state: row.state, sequence: row.sequence,
    ...present({round_key: row.roundKey, tool: row.tool, action: row.action,
      start_ms: row.startMs, end_ms: row.endMs, duration_ms: row.durationMs}),
    ...(Object.keys(usage).length ? {usage} : {}),
  });
}

export function publicEvent(row: Row) {
  const {message_key: _, ...event} = recordedEvent(row);
  return {...event, message_id: row.messageId};
}
