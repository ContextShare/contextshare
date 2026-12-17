import { and, count, desc, eq, sql } from 'drizzle-orm';
import { os } from '../../search/client';
import { visibleTasksFilter } from './board-access';
import { db } from './db';
import { sessions, tasks } from './schema';
import { visibleSessionsFilter } from './session-access';
import type { UiActor } from './ui-auth';

const pageSize = 10;
type Coverage = { messages: number; passages: number; ready: boolean };
const validCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

// Never request indexed source text or vectors. The index can outlive a
// deleted message, an edited title or a revoked link to a session.
async function coverage(ids: string[]) {
  const allowed = new Set(ids);
  const rows = new Map<string, Coverage>();
  const data = await os('/_search', 'POST', {
    size: 0, _source: false, track_total_hits: true,
    query: {bool: {filter: [{terms: {sid: ids}}, {ids: {values: ids}}]}},
    aggs: {sessions: {terms: {field: 'sid', size: ids.length}, aggs: {
      messages: {value_count: {field: 'messages.ordinal'}},
      passages: {nested: {path: 'passages'}},
      ready: {filter: {term: {ready: true}}},
    }}},
  }, 5000);
  const result = data?.aggregations?.sessions;
  const total = data?.hits?.total;
  if (data?.timed_out !== false || data?._shards?.failed !== 0 || total?.relation !== 'eq' ||
      !Array.isArray(result?.buckets) || result.sum_other_doc_count !== 0 ||
      total.value !== result.buckets.length || total.value > ids.length) throw Error('Incomplete index');
  for (const row of result.buckets) {
    if (!allowed.has(row?.key) || rows.has(row.key) || row.doc_count !== 1 ||
        !validCount(row.messages?.value) || !validCount(row.passages?.doc_count) ||
        ![0, 1].includes(row.ready?.doc_count)) throw Error('Invalid index entry');
    rows.set(row.key, {messages: row.messages.value, passages: row.passages.doc_count, ready: row.ready.doc_count === 1});
  }
  return rows;
}

async function catalog(actor: UiActor, taskId: string, page: number) {
  return db.transaction(async tx => {
    const [task] = await tx.select({id: tasks.id}).from(tasks)
      .where(and(eq(tasks.id, taskId), visibleTasksFilter(actor))).limit(1);
    if (!task) return null;
    const where = and(eq(sessions.taskId, taskId), visibleSessionsFilter(actor));
    const [summary] = await tx.select({total: count()}).from(sessions).where(where);
    const rows = await tx.select({id: sessions.id, title: sessions.title,
      messages: sql<number>`(select count(*) from messages m where m.session_id = sessions.id)`.mapWith(Number),
    }).from(sessions).where(where).orderBy(desc(sessions.createdAt), sessions.id)
      .offset((page - 1) * pageSize).limit(pageSize);
    return {...summary, rows};
  }, {isolationLevel: 'repeatable read'});
}

export async function taskSearchIndex(actor: UiActor, taskId: string, page: number, enhanced: boolean) {
  const before = await catalog(actor, taskId, page);
  if (!before) return null;
  const ids = before.rows.map(r => r.id);
  const indexed = enhanced && ids.length ? await coverage(ids).catch(() => null) : null;
  // Repeat both checks after the network call, even during an outage. Join
  // by exact ID so an equally sized replacement page cannot inherit counts.
  const current = enhanced && ids.length ? await catalog(actor, taskId, page) : before;
  if (!current) return null;
  const samePage = current.rows.length === ids.length && current.rows.every((row, i) => row.id === ids[i]);
  const available = indexed && samePage;
  return {
    taskId, page, pageSize, total: current.total, checkedAt: new Date().toISOString(),
    state: !enhanced ? 'unconfigured' : !current.rows.length ? 'empty' : available ? 'available' : 'unavailable',
    rows: current.rows.map(row => ({...row, indexed: available && indexed ? indexed.get(row.id) ?? null : null})),
  };
}
export type TaskIndexPage = NonNullable<Awaited<ReturnType<typeof taskSearchIndex>>>;
