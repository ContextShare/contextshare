import { z } from 'zod';

export const STATS_BODY_BYTES = 256 * 1024;
export const STATS_PAGE_SIZE = 200;
export const STATS_SESSION_LIMIT = 50_000;
export const statsKey = z.string().length(64).regex(/^[a-f0-9]+$/);
const count = z.number().int().min(0).max(2_147_483_647);
const timestamp = z.number().int().min(946684800000).max(4102444800000);

const usage = z.object({
  input: count.optional(),
  output: count.optional(),
  cached: count.optional(),
  reasoning: count.optional(),
  total: count.optional(),
}).strict().refine(({input, output, cached, reasoning, total}) => {
  if ([input, output, cached, reasoning, total].every(v => v === undefined)) return false;
  if (cached !== undefined && input !== undefined && cached > input) return false;
  if (reasoning !== undefined && output !== undefined && reasoning > output) return false;
  if (total === undefined) return true;
  if (input !== undefined && output !== undefined) return total === input + output;
  return total >= (input ?? cached ?? 0) + (output ?? reasoning ?? 0);
});

export const statsEvent = z.object({
  key: statsKey,
  kind: z.enum(['message', 'round', 'model', 'tool']),
  state: z.enum(['running', 'complete', 'failed', 'cancelled', 'unknown']),
  message_key: z.string().max(200).regex(/^[a-f0-9]{64}:[0-9]+$/),
  sequence: count,
  round_key: statsKey.optional(),
  start_ms: timestamp.optional(),
  end_ms: timestamp.optional(),
  duration_ms: z.number().int().min(0).max(2_678_400_000).optional(),
  tool: z.enum([
    'exec_command', 'write_stdin', 'apply_patch', 'read_file', 'list_dir', 'search', 'web',
    'browser', 'agent', 'approval', 'plan', 'mcp', 'image', 'other',
  ]).optional(),
  usage: usage.optional(),
}).strict().refine(e => {
  if ((e.kind === 'tool') !== (e.tool !== undefined)) return false;
  if (e.usage && e.kind !== 'model' && e.kind !== 'message') return false;
  if (e.kind === 'round' && e.round_key !== undefined && e.round_key !== e.key) return false;
  if (e.start_ms !== undefined && e.end_ms !== undefined) {
    if (e.end_ms < e.start_ms) return false;
    if (e.duration_ms !== undefined && e.duration_ms !== e.end_ms - e.start_ms) return false;
  }
  return true;
});
export type StatsEvent = z.infer<typeof statsEvent>;

export const statsUpload = z.object({
  native_id: z.string().uuid(),
  run_id: z.string().uuid(),
  fingerprint: statsKey,
  events: z.array(statsEvent).min(1).max(200),
}).strict().refine(body => new Set(body.events.map(event => event.key)).size === body.events.length);
export type StatsUpload = z.infer<typeof statsUpload>;

/** A replay may enrich an in-progress record. Never erase a reported value,
 * change the anchor, count a key twice, or replace a terminal outcome. */
export function mergeStatsEvent(old: StatsEvent, update: StatsEvent): StatsEvent | null {
  for (const field of ['key', 'kind', 'message_key', 'sequence', 'round_key', 'tool', 'start_ms', 'end_ms', 'duration_ms'] as const) {
    if (old[field] !== undefined && update[field] !== undefined && old[field] !== update[field]) return null;
  }
  for (const field of ['input', 'output', 'cached', 'reasoning', 'total'] as const) {
    if (old.usage?.[field] !== undefined && update.usage?.[field] !== undefined &&
        old.usage[field] !== update.usage[field]) return null;
  }
  let state = old.state;
  if (state === 'unknown' || (state === 'running' && update.state !== 'unknown')) state = update.state;
  else if (update.state !== 'unknown' && update.state !== 'running' && state !== update.state) return null;

  const merged = statsEvent.safeParse({
    ...old, ...update, state,
    ...(old.usage || update.usage ? {usage: {...old.usage, ...update.usage}} : {}),
  });
  return merged.success ? merged.data : null;
}
