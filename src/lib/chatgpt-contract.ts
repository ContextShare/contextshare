import { z } from 'zod';
import { maxImportedBytes } from './imported-text';

export const maxBatchBytes = maxImportedBytes;
export const maxBatchMessages = 20;
export const uuid = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i).toLowerCase();
export const label = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(s=>!/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s));

const count = z.number().int().min(0).max(2_147_483_647);
const timestamp = z.number().int().min(946684800000).max(4102444800000);
const instant = z.string().max(40).datetime({offset:true})
  .refine(value=>timestamp.safeParse(Date.parse(value)).success);
const duration = z.number().int().min(0).max(2_678_400_000);
const usage = z.object({
  input_tokens:count.optional(),
  output_tokens:count.optional(),
  cached_tokens:count.optional(),
  reasoning_tokens:count.optional(),
  total_tokens:count.optional(),
}).strict().refine(({input_tokens:i,output_tokens:o,cached_tokens:c,reasoning_tokens:r,total_tokens:t})=>{
  if ([i,o,c,r,t].every(value=>value===undefined)) return false;
  if (i!==undefined && c!==undefined && c>i) return false;
  if (o!==undefined && r!==undefined && r>o) return false;
  if (t===undefined) return true;
  if (i!==undefined && o!==undefined) return t===i+o;
  return t >= (i ?? c ?? 0) + (o ?? r ?? 0);
});
const toolId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const toolName = z.string().trim().regex(/^[a-zA-Z0-9_.:+ /-]{1,100}$/);
// The rendered activity and its exported call can use different labels.
// A shared Stats category alone does not identify the same operation.
const toolAliases = new Map([
  ['web_search','web.search'], ['image_generation','image_gen'], ['python','code_interpreter'],
]);
export const sameToolName = (a:string,b:string) => (toolAliases.get(a) ?? a)===(toolAliases.get(b) ?? b);

const toolCall = z.object({
  id:toolId.optional(),
  name:toolName,
  state:z.enum(['running','complete','failed','cancelled','unknown']).optional(),
  start_ms:timestamp.optional(),
  end_ms:timestamp.optional(),
  duration_ms:duration.optional(),
}).strict().refine(({start_ms:start,end_ms:end,duration_ms:elapsed})=>
  start===undefined || end===undefined || (end>=start && (elapsed===undefined || elapsed===end-start)));

export const importMessage = z.object({
  id:uuid,
  role:z.enum(['user','assistant','tool']),
  // Cheap string bound. The history planner and HTTP reader bound the entire encoded batch.
  content:z.string().min(1).max(maxBatchBytes).refine(s=>!/[\x00\ud800-\udfff]/u.test(s)),
  model:label(128).optional(),
  provider_timestamp:instant.optional(),
  parent_id:uuid.optional(),
  usage:usage.optional(),
  duration_ms:duration.optional(),
  tool_calls:z.array(toolCall).min(1).max(64).optional(),
  tool_call_id:toolId.optional(),
  tool_name:toolName.optional(),
}).strict().refine(m=>{
  if (m.id===m.parent_id) return false;
  if (m.role==='tool' ? !m.tool_name && !m.tool_call_id : m.tool_name || m.tool_call_id) return false;
  const ids = (m.tool_calls ?? []).flatMap(call=>call.id ? [call.id] : []);
  return new Set(ids).size===ids.length;
});

// The local planner reads a conversation in chunks before assigning its
// selected tip to the one outgoing batch containing that message.
export const historyChunkSchema = z.object({
  conversation_id:uuid,
  title:label(200).optional(),
  project_id:z.string().regex(/^g-p-(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i)
    .toLowerCase().optional(),
  project_label:label(256).optional(),
  project_label_unavailable:z.literal(true).optional(),
  source_url:z.string().max(100).optional(),
  created_at:instant.optional(),
  updated_at:instant.optional(),
  active_leaf_id:uuid.optional(),
  following_message_ids:z.array(uuid).min(1).max(maxBatchMessages).optional(),
  messages:z.array(importMessage).min(1).max(maxBatchMessages),
}).strict().refine(batch=>
  (!batch.following_message_ids ||
    (new Set(batch.following_message_ids).size===batch.following_message_ids.length &&
     !batch.messages.some(m=>batch.following_message_ids?.includes(m.id)))) &&
  !(batch.project_label_unavailable && batch.project_label) &&
  (batch.source_url===undefined || batch.source_url==='https://chatgpt.com/c/'+batch.conversation_id) &&
  (!batch.created_at || !batch.updated_at || Date.parse(batch.created_at)<=Date.parse(batch.updated_at)));

export type Batch = z.infer<typeof historyChunkSchema>;
export const includesLeaf = (batch: Batch) => !batch.active_leaf_id || batch.messages.some(m=>m.id===batch.active_leaf_id);
export const importSchema = historyChunkSchema.refine(includesLeaf);
