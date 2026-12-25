import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from './db';
import { bindReceipt, type measureRetrieval } from './context-retrieval';
import {
  contextKinds, contextLevels, type ContextKind, type ContextLevel,
} from './context-usage-contract';

type Retrieval = {
  ownerId: string;
  sessionId: string;
  taskId: string | null;
  kind: ContextKind;
  level: ContextLevel;
  response: unknown;
  retrieval?: ReturnType<typeof measureRetrieval>;
  references: ReadonlyArray<{
    taskId: string | null;
    sessionId?: string | null;
    value: unknown;
    // Only descriptions and message bodies present in this reference.
    content?: ReadonlyArray<string | null>;
  }>;
  // For an empty unchanged check, response still holds the equivalent JSON
  // receipt so Rules savings remain comparable across client versions.
  l1?: {full: unknown; withRules: unknown; result: 'history' | 'rules_only' | 'unchanged'; noContent?: boolean};
};

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

// An event can be visible via the general activity log. Count distinct
// sources within the account without recording their IDs or titles there.
function sourceKey(owner: string, type: 'session' | 'task', id: string) {
  return createHash('sha256').update(JSON.stringify([owner, type, id])).digest('hex');
}

/**
 * Measure a successful response body before HTTP compression. Each reference
 * is a disjoint piece of the response. Outer keys and separators count only
 * towards total bytes. The task and session dimensions can overlap.
 *
 * Recording belongs to PCP core and continues when the Stats display is off.
 * Measurement failure must never withhold context from an authorized reader.
 */
export async function recordContextUsage(input: Retrieval) {
  try {
    const {ownerId, sessionId, taskId, kind, level, response, references} = input;
    if (!ownerId || !sessionId || !taskId || !contextKinds.includes(kind) || !contextLevels.includes(level)) return;
    const tasks = new Set<string>(), sessions = new Set<string>();
    const readTasks = new Set<string>(), readSessions = new Set<string>();
    const noContent = kind === 'L1' && level === 'L1' && input.l1?.result === 'unchanged' &&
      input.l1.noContent === true && references.length === 0;
    const jsonBytes = size(response);
    const bytes = noContent ? 0 : jsonBytes;
    let otherTaskBytes = 0, otherSessionBytes = 0;
    let contentBytes = 0, externalContentBytes = 0;
    for (const ref of references) {
      const task = ref.taskId && ref.taskId !== taskId ? ref.taskId : null;
      const session = ref.sessionId && ref.sessionId !== sessionId ? ref.sessionId : null;
      const text = (kind === 'detail' || kind === 'history') && ref.content
        ? ref.content.reduce((n, value) => value?.trim() ? n + Buffer.byteLength(value, 'utf8') : n, 0)
        : 0;
      contentBytes += text;
      if (!task && !session) continue;
      // An external transcript can belong to both another session and
      // another task. Count the text just once, including in mixed reads.
      externalContentBytes += text;
      if (text && task) readTasks.add(task);
      if (text && session) readSessions.add(session);
      const length = ref.value === response ? bytes : size(ref.value);
      if (task) { tasks.add(task); otherTaskBytes += length; }
      if (session) { sessions.add(session); otherSessionBytes += length; }
    }
    if (Math.max(otherTaskBytes, otherSessionBytes, contentBytes) > bytes) throw new Error('Overlapping context references');
    let l1;
    if (kind === 'L1' && input.l1) {
      const {full, withRules, result} = input.l1;
      const withRulesBytes = withRules === response ? jsonBytes : size(withRules);
      const fullBytes = full === withRules ? withRulesBytes : size(full);
      // Omitting the receipt saves its envelope in addition to the history.
      const rulesSaved = withRulesBytes - jsonBytes;
      l1 = {result, full_bytes:fullBytes, history_saved_bytes:fullBytes - rulesSaved - bytes,
        rules_saved_bytes:rulesSaved, ...(noContent ? {no_content:true} : {})};
    }
    const read = input.retrieval;
    if (read && Object.values(read.sizes).reduce((n, size) => n + size, 0) > bytes)
      throw new Error('Overlapping response text');
    const details = {
      ...(read ? {v:3,...read.sizes} : {v:2}), task_id: taskId, kind, level, bytes, l1,
      content_bytes:contentBytes, external_content_bytes:externalContentBytes,
      read_tasks:Array.from(readTasks, id => sourceKey(ownerId, 'task', id)),
      read_sessions:Array.from(readSessions, id => sourceKey(ownerId, 'session', id)),
      other_task_bytes: otherTaskBytes, other_session_bytes: otherSessionBytes,
      other_tasks: Array.from(tasks, id => sourceKey(ownerId, 'task', id)),
      other_sessions: Array.from(sessions, id => sourceKey(ownerId, 'session', id)),
    };
    // Only serialize the closed set of measurements, never input, response
    // fragments, question text, HTTP headers, URLs or credentials.
    const record = sql`
      INSERT INTO events (id,session_id,action,actor,details_json,created_at)
      SELECT 'evt_'||gen_random_uuid()::text,s.id,'context.usage',${'user:'+ownerId},
        ${JSON.stringify(details)}::text::jsonb,clock_timestamp()
      FROM sessions s JOIN tasks t ON t.id=s.task_id AND t.owner_user_id=s.owner_user_id
      WHERE s.id=${sessionId} AND s.task_id=${taskId} AND s.owner_user_id=${ownerId}
        AND NOT s.archived AND s.class<>'group' AND s.mode<>'locked'`;
    if (!read || noContent || l1?.result === 'unchanged') {
      await db.execute(record);
      return;
    }
    const [row] = await db.execute<{receipt:string}>(sql`
      WITH recorded AS (${record} RETURNING id)
      INSERT INTO context_retrievals(event_id,owner_id,session_id,task_id,instance_id,run_id,home_hash,rule_digest)
      SELECT id,${ownerId},${sessionId},${taskId},${read.instance},${read.run},${read.homeHash},${read.ruleDigest}
      FROM recorded RETURNING receipt`);
    if (row) bindReceipt(response,row.receipt);
  } catch {
    console.warn('Unable to record context usage. This retrieval will be unmeasured.');
  }
}
