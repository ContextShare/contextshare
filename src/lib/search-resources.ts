import { sql, type SQL } from 'drizzle-orm';
import { approvalResults } from '@features/approval/search';
import { artifactResults } from '@features/artifacts/search';
import { ruleResults } from '@features/rules/search';
import { statsResults } from '@features/stats/search';
import { componentSettings } from './component-settings';
import { db } from './db';
import { catalogText, literalLike, type SearchFilters } from './search-filters';
import type { SearchHit, SearchScope } from './search-options';
import type { SearchQuery } from './search-query';
import type { UiActor } from './ui-auth';

type Category = 'approvals' | 'rules' | 'artifacts' | 'stats' | 'messaging';
type Resources = Partial<Record<Category, {total: number; hits: SearchHit[]}>>;
type Row = {id: string; title: string; total: number; task_id?: string; session_id?: string; project_id?: string};
const encode = encodeURIComponent;

/** Core owns the catalog. The optional ranking engine never receives these
 * records. Read names, counts and access from the same database snapshot. */
export async function searchResources(actor: UiActor, query: SearchQuery, filters: SearchFilters,
  scope: SearchScope, limit = 20): Promise<Resources> {
  const owner = actor.userId;
  const visible = filters.sessions ?? sql`true`;
  const match = (field: SQL) => catalogText(query, term => sql`(${field}) ILIKE ${literalLike(term)}`) ?? sql`true`;
  return db.transaction(async tx => {
    const result: Resources = {};
    const [account] = actor.kind === 'user' ? await tx.execute<{prefs: unknown}>(sql`
      SELECT component_preferences AS prefs FROM users WHERE id=${owner} AND is_admin=${actor.isAdmin} FOR SHARE`) : [];
    if (actor.kind === 'user' && !account) return result;
    const enabled = new Set(componentSettings(account?.prefs).components.filter(c => c.enabled).map(c => c.id));
    async function collect(key: Category, source: SQL, href: (r: Row) => string) {
      const selected = scope === 'all' || scope === key;
      if (!selected) {
        const [count] = await tx.execute<{total: number}>(sql`SELECT count(*)::int AS total FROM (${source}) matches`);
        result[key] = {total: count.total, hits: []};
        return;
      }
      const rows = await tx.execute<Row>(sql`SELECT *, (count(*) OVER ())::int AS total FROM (${source}) matches
        ORDER BY activity DESC, id LIMIT ${limit}`);
      result[key] = {total: rows[0]?.total ?? 0, hits: rows.map(row => ({id: row.id, title: row.title, href: href(row)}))};
    }
    if (account && enabled.has('contextapproval')) {
      const source = approvalResults(owner, visible, match);
      if (source) await collect('approvals', source, r => '/approvals?id=' + encode(r.id));
    }
    if (enabled.has('contextartifacts')) {
      const source = artifactResults(owner, !!account, visible, filters, match);
      if (source) await collect('artifacts', source, r => r.task_id ? '/artifacts?task_id=' + encode(r.task_id) + '&file_id=' + encode(r.id)
          : '/dashboard?session=' + encode(r.session_id!));
    }
    if (account && enabled.has('contextrules')) {
      const source = ruleResults(actor, filters, match);
      if (source) await collect('rules', source, r => '/rules?project_id=' + encode(r.project_id!) + '&rule_id=' + encode(r.id)
          + (r.task_id ? '&task_id=' + encode(r.task_id) : ''));
    }
    if (account && enabled.has('contextstats')) {
      const source = statsResults(owner, visible, match);
      if (source) await collect('stats', source, r => '/dashboard?session=' + encode(r.id) + '&stats=1');
    }
    // Messaging is part of core. Use the same session visibility predicate as
    // the transcript, including principal links and admin-only group chats.
    await collect('messaging', sql`
      SELECT sessions.id,sessions.title,sessions.updated_at AS activity FROM sessions
      WHERE NOT sessions.archived AND (${visible}) AND sessions.external_key ~ '^pcp:(dm|group):'
        AND (${match(sql`sessions.title`)} OR EXISTS (SELECT FROM messages m WHERE m.session_id=sessions.id
          AND ${match(sql`m.content`)}))`, r => '/dashboard?session=' + encode(r.id));
    return result;
  }, {isolationLevel: 'repeatable read'});
}
