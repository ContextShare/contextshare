import { and, ilike, or, asc, count, desc, eq, inArray, sql, type SQLWrapper } from 'drizzle-orm';
import { db } from './db';
import { compactions, messages, projectAliases, projects, sessions, tasks } from './schema';
import { literalLike, aliasMatch, catalogText, projectTagMatch, taskNameMatch, type SearchFilters } from './search-filters';
import type { SearchQuery } from './search-query';
import { searchSessions } from '@features/search/engine';
import { keywordPattern, type SearchMode } from './search-options';

const limit = 20;

// OpenSearch can take seconds to respond. A newly visible session must
// never compensate for a revoked one in an aggregate or a completion.
// A single parameter avoids an SQL bind per session on large accounts.
export async function checkSessionScope(filters: SearchFilters, allowed: readonly string[]) {
  if (!allowed.length) return;
  const [row] = await db.select({total: count()}).from(sessions).where(and(filters.sessions,
    sql`${sessions.id} IN (SELECT jsonb_array_elements_text(${JSON.stringify(allowed)}::text::jsonb))`));
  if (row.total !== allowed.length) throw new Error('Search scope changed');
}

const windowCount = sql<number>`count(*) over ()`.mapWith(Number);
function page<T extends { total: number }>(rows: T[]) {
  return { total: rows[0]?.total ?? 0, hits: rows.map(({ total: _, ...hit }) => hit) };
}

export async function searchProjectTags(query: SearchQuery, filters: SearchFilters, includeHits = true) {
  const where = and(filters.projects, catalogText(query, projectTagMatch));
  if (!includeHits) {
    const [row] = await db.select({ total: count() }).from(projects).where(where);
    return { total: row.total, hits: undefined };
  }
  const alias = sql`(select ${projectAliases.aliasKey} from ${projectAliases} where ${aliasMatch(query.keywords || query.phrases[0] || '')} order by ${projectAliases.aliasKey} limit 1)`;
  return page(await db.select({ id: projects.id, title: projects.displayName, snippet: sql<string>`coalesce(${alias}, ${projects.canonicalKey})`, total: windowCount })
    .from(projects).where(where).orderBy(asc(projects.displayName), asc(projects.id)).limit(limit));
}

export async function searchTaskNames(query: SearchQuery, filters: SearchFilters, includeHits = true) {
  const where = and(filters.tasks, catalogText(query, taskNameMatch));
  if (!includeHits) {
    const [row] = await db.select({ total: count() }).from(tasks).where(where);
    return { total: row.total, hits: undefined };
  }
  return page(await db.select({ id: tasks.id, title: tasks.title, total: windowCount }).from(tasks).where(where)
    .orderBy(asc(tasks.title), asc(tasks.id)).limit(limit));
}

/** Only OpenSearch IDs cross the index boundary. Read a bounded excerpt from a
 * currently visible, live record so deleted or edited messages cannot leak. */
export async function searchSessionContent(query: SearchQuery, filters: SearchFilters, mode: SearchMode, includeHits = true, enhanced = true) {
  const visible = filters.sessions;
  const q = query.text;
  const fields = { id: sessions.id, title: sessions.title, device: sessions.deviceId };
  if (!q) {
    if (!includeHits) {
      const [row] = await db.select({ total: count() }).from(sessions).where(visible);
      return { total: row.total };
    }
    const { hits, total } = page(await db.select({ ...fields, total: windowCount }).from(sessions)
      .where(visible).orderBy(desc(sessions.updatedAt), asc(sessions.id)).limit(limit));
    return { results: hits, total, semantic: false };
  }
  // Even admins should not count deleted rows awaiting index reconciliation.
  const allowed = (await db.select({ id: sessions.id }).from(sessions).where(visible)).map(row => row.id);
  const indexed = enhanced ? await searchSessions(query.keywords, allowed, mode, includeHits, query.phrases)
    .catch(() => null) : null;
  // Recheck even on failure. A grant may have moved during the engine request.
  if (!indexed) await checkSessionScope(filters, allowed);
  const { ids, semantic, total } = indexed ?? await coreSessionHits(query, filters, includeHits);
  if (!includeHits || !ids.length) {
    await checkSessionScope(filters, allowed);
    return includeHits ? {results: [], semantic, total} : {total};
  }
  const initial = new Set(allowed);
  const top = ids.filter(id => initial.has(id)).slice(0, limit);
  const pattern = keywordPattern(q, true);
  const excerpt = (field: SQLWrapper) => sql`(select substring(${field} from greatest(pos - 60, 1) for ${Math.max(240, q.length + 60)})
    from regexp_instr(${field}, ${pattern}, 1, 1, 0, 'i') as pos where pos > 0)`;
  const snippet = sql<string | null>`coalesce(
    (select ${excerpt(messages.content)} from ${messages} where ${eq(messages.sessionId, sessions.id)}
      and ${messages.content} ~* ${pattern} order by ${messages.ordinal} limit 1),
    ${excerpt(sessions.contextTitle)}, ${excerpt(sessions.contextSummary)},
    (select ${excerpt(compactions.summary)} from ${compactions} where ${eq(compactions.sessionId, sessions.id)}
      and ${compactions.summary} ~* ${pattern} order by ${compactions.createdAt} desc limit 1))`;
  const rows = await db.select({ ...fields, snippet }).from(sessions)
    .where(and(visible, inArray(sessions.id, top)));
  await checkSessionScope(filters, allowed);
  const byId = new Map(rows.map(row => [row.id, row]));
  return { results: top.flatMap(id => byId.get(id) ?? []), semantic, total };
}

/** The core searches the same live text families as the optional session index. */
export function sessionText(term: string | import('drizzle-orm').SQL) {
  const pattern = literalLike(term);
  return or(ilike(sessions.title, pattern), ilike(sessions.contextTitle, pattern),
    ilike(sessions.contextSummary, pattern),
    sql`exists (select 1 from ${messages} where ${eq(messages.sessionId, sessions.id)}
      and ${messages.content} ilike ${pattern})`,
    sql`exists (select 1 from ${compactions} where ${eq(compactions.sessionId, sessions.id)}
      and ${compactions.summary} ilike ${pattern})`)!;
}

export async function coreSessionHits(query: SearchQuery, filters: SearchFilters, includeHits = true) {
  const where = and(filters.sessions, catalogText(query, sessionText));
  if (!includeHits) {
    const [row] = await db.select({total: count()}).from(sessions).where(where);
    return {ids: [] as string[], semantic: false, total: row.total};
  }
  const rows = await db.select({id: sessions.id, title: sessions.title, total: windowCount}).from(sessions)
    .where(where).orderBy(desc(sessions.updatedAt), asc(sessions.id)).limit(limit);
  return {ids: rows.map(r => r.id), total: rows[0]?.total ?? 0, semantic: false};
}
