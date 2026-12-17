import { z } from 'zod';
import { uncertainty } from '../contextapproval.mjs';

const text = (limit: number) => z.string().trim().min(1).max(limit);
const choiceId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const choice = z.object({
  id: choiceId, label: text(180), advantage: text(600), drawback: text(600),
  confidence: z.number().finite().nullable().optional(),
}).strict();
const storedQuestion = z.object({
  title: text(200), where: text(500), why: text(2000), how: text(2000), context: text(2000),
  evidence: z.array(text(300)).max(10).optional(),
  impact: z.enum(['normal', 'destructive', 'security']), urgency: z.enum(['normal', 'urgent']),
  options: z.array(choice).min(2).max(12), recommended_id: choiceId.nullable().optional(),
}).strict().refine(q => {
  const ids = new Set(q.options.map(o => o.id));
  return ids.size === q.options.length && (!q.recommended_id || ids.has(q.recommended_id));
});

// Keep pre-enforcement history readable. Only new submissions require scores.
export type Question = z.infer<typeof storedQuestion>;
export const questionSchema = storedQuestion.refine(q => uncertainty(q.options) !== null, {
  path: ['options'], message: 'Provide model confidence for every option, totaling one.',
});
export type Decision = { id: string; choice_id: string; reason: string; at: string };
export type HistoryEntry = {
  revision: number; at: string; actor: string; action: string; text: string | null; question?: Question;
};
export type ApprovalState = 'open' | 'clarification' | 'answered' | 'claimed' | 'consumed' |
  'local' | 'expired' | 'cancelled' | 'offline';
export type ApprovalItem = {
  id: string; revision: number; session_id: string; task_id: string; project_id: string | null;
  device_id: string; agent: string; native_id: string; run_id: string;
  created_at: string; expires_at: string; updated_at: string; state: ApprovalState;
  question: Question; clarification: string | null; decision: Decision | null;
  uncertainty: number | null; can_clarify: boolean; can_local: boolean; history: HistoryEntry[];
};

const id = z.string().uuid().toLowerCase();
const revision = z.number().int().positive().max(2147483647);
const ref = { id, revision };
const binding = { id, native_id: id, run_id: id, session_id: text(150), task_id: text(150) };
const bound = { ...binding, revision };
const decision = { ...bound, decision_id: id };
export const pluginSchema = z.discriminatedUnion('action', [
  z.object({ ...binding, action: z.literal('create'), expires_at: z.string().datetime({offset:true})
    .refine(value => Number.isFinite(Date.parse(value))).transform(value => new Date(value).toISOString()),
    capabilities: z.array(z.enum(['decision.wait.v1', 'decision.clarify.v1'])).max(2), question: questionSchema }).strict(),
  z.object({ ...bound, action: z.literal('poll') }).strict(),
  z.object({ ...bound, action: z.literal('revise'), question: questionSchema, response: text(2000) }).strict(),
  z.object({ ...bound, action: z.literal('cancel') }).strict(),
  z.object({ ...decision, action: z.literal('consume') }).strict(),
  z.object({ ...decision, action: z.literal('ack') }).strict(),
]);
export type PluginRequest = z.infer<typeof pluginSchema>;
const selection = z.object(ref).strict();
const recommendation = selection.extend({ choice_id: choiceId });
const unique = (rows: {id: string}[]) => new Set(rows.map(r => r.id)).size === rows.length;
export const humanSchema = z.discriminatedUnion('action', [
  z.object({ ...ref, action: z.literal('answer'), choice_id: choiceId, reason: z.string().trim().max(2000).optional() }).strict(),
  z.object({ ...ref, action: z.literal('clarify'), text: text(2000) }).strict(),
  z.object({ ...ref, action: z.literal('local') }).strict(),
  z.object({ action: z.literal('preview'), items: z.array(selection).min(1).max(100).refine(unique) }).strict(),
  z.object({ action: z.literal('confirm'), preview_id: id, items: z.array(recommendation).min(1).max(100).refine(unique) }).strict(),
]);
export type HumanRequest = z.infer<typeof humanSchema>;
export type Recommendation = z.infer<typeof recommendation>;

export { uncertainty, compareItems } from '../contextapproval.mjs';
