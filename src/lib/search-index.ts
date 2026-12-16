import { and, count, countDistinct, desc, eq, inArray } from 'drizzle-orm';
import { indexHealth, indexStats, os } from '../../search/client';
import { db } from './db';
import { messages, sessions } from './schema';
import { visibleSessionsFilter } from './session-access';
import type { UiActor } from './ui-auth';
import type { IndexCounts, IndexOperations, SearchStatus } from './search-options';
import { lexicalSessionQuery } from './session-search';

// Bound the terms filter, database round trips and UI work. Full queries
// retain the existing search catalog and are independent of this sample.
const limit = 5000;
async function visibleSlice(actor: UiActor) {
  const rows = await db.select({id: sessions.id}).from(sessions).where(visibleSessionsFilter(actor))
    .orderBy(desc(sessions.createdAt), sessions.id).limit(limit + 1);
  return {ids: rows.slice(0, limit).map(r => r.id), limited: rows.length > limit};
}

export function dashboardsUrl(actor: UiActor) {
  if (actor.kind !== 'user' || !actor.isAdmin || !process.env.PCP_SEARCH_DASHBOARDS_URL) return;
  try {
    const url = new URL(process.env.PCP_SEARCH_DASHBOARDS_URL);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch { /* An invalid optional link stays hidden. */ }
}

// Request aggregate counts only, scoped to records in PostgreSQL. In this
// mapping every message has one numeric ordinal and each session one doc.
export async function indexCounts(ids: string[]): Promise<IndexCounts> {
  const data = await os('/_search', 'POST', {
    size: 0, _source: false, track_total_hits: true,
    query: ids.length ? {bool: {filter: [{terms: {sid: ids}}, {ids: {values: ids}}]}} : {match_none: {}},
    aggs: {messages: {value_count: {field: 'messages.ordinal'}}, ready: {filter: {term: {ready: true}}}},
  }, 5000);
  const total = data?.hits?.total;
  const messages = data?.aggregations?.messages?.value;
  const ready = data?.aggregations?.ready?.doc_count;
  if (data?.timed_out !== false || data?._shards?.failed !== 0 || total?.relation !== 'eq' ||
      ![total.value, messages, ready].every(n => Number.isSafeInteger(n) && n >= 0) ||
      total.value > ids.length || ready > total.value || (!total.value && messages)) {
    throw new Error('Incomplete index counters');
  }
  return {sessions: total.value, messages, ready};
}

function counter(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Index-wide data may include deleted sessions or nested passage documents.
 * Only a signed-in OIDC administrator may trigger these probes. */
export async function indexOperations(actor: UiActor): Promise<IndexOperations | undefined> {
  if (actor.kind !== 'user' || !actor.isAdmin || !process.env.PCP_SEARCH_URL?.trim()) return;
  const [health, stats] = await Promise.all([
    indexHealth().catch(() => undefined), indexStats().catch(() => undefined),
  ]);
  const status = health?.status;
  const primaries = counter(health?.number_of_shards);
  const replicas = counter(health?.number_of_replicas);
  return {
    health: status === 'green' || status === 'yellow' || status === 'red' ? status : null,
    active_shards: counter(health?.active_shards),
    total_shards: primaries && replicas !== null ? counter(primaries * (1 + replicas)) : null,
    unassigned_shards: counter(health?.unassigned_shards),
    store_bytes: counter(stats?.total?.store?.size_in_bytes),
    documents: counter(stats?.primaries?.docs?.count),
    deleted_documents: counter(stats?.primaries?.docs?.deleted),
    search_queries: counter(stats?.total?.search?.query_total),
    index_operations: counter(stats?.primaries?.indexing?.index_total),
  };
}

export async function searchStatus(actor: UiActor): Promise<SearchStatus> {
  const {ids, limited} = await visibleSlice(actor);
  const configured = Boolean(process.env.PCP_SEARCH_URL?.trim());
  const [indexed, operations] = await Promise.all([
    configured ? indexCounts(ids).catch(() => null) : null, indexOperations(actor),
  ]);
  // Do not report stale totals if a grant, owner or membership changed.
  const [visible] = ids.length
    ? await db.select({sessions: countDistinct(sessions.id), messages: count(messages.id)})
      .from(sessions).leftJoin(messages, eq(messages.sessionId, sessions.id))
      .where(and(visibleSessionsFilter(actor), inArray(sessions.id, ids)))
    : [{sessions: 0, messages: 0}];
  if (visible.sessions !== ids.length) throw new Error('Search scope changed');
  return {
    state: indexed ? 'available' : configured ? 'unavailable' : 'unconfigured',
    visible, indexed, limited, operations,
    checked_at: new Date().toISOString(), dashboards_url: dashboardsUrl(actor),
  };
}

/** Local find is literal. The supplemental lookup treats terms as plain
 * keywords and returns live titles only, never excerpts or index contents. */
export async function quickSearch(actor: UiActor, q: string) {
  if (!process.env.PCP_SEARCH_URL?.trim()) throw new Error('Index unavailable');
  const {ids, limited} = await visibleSlice(actor);
  if (!ids.length) return {results: [], limited};
  const data = await os('/_search', 'POST', {
    query: lexicalSessionQuery(q, ids), size: 5, _source: false, track_total_hits: false,
  }, 5000);
  if (data?.timed_out !== false || data?._shards?.failed !== 0 || !Array.isArray(data?.hits?.hits) ||
      data.hits.hits.length > 5) throw new Error('Incomplete index lookup');
  const allowed = new Set(ids);
  const ranked = data.hits.hits.map((hit: {_id?: unknown}) => hit?._id)
    .filter((id: unknown): id is string => typeof id === 'string' && allowed.has(id)) as string[];
  if (!ranked.length) return {results: [], limited};
  const rows = await db.select({id: sessions.id, title: sessions.title}).from(sessions)
    .where(and(visibleSessionsFilter(actor), inArray(sessions.id, ranked)));
  const current = new Map(rows.map(r => [r.id, r]));
  return {results: [...new Set(ranked)].flatMap(id => current.get(id) ?? []), limited};
}
