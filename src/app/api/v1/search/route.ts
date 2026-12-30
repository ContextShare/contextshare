import { NextResponse } from 'next/server';
import { privateJson } from '@/lib/private-json';
import { searchEndpoint } from '@/lib/search-access';
import { boundedJson } from '@/lib/bounded-body';
import { searchProjectTags, searchTaskNames, searchSessionContent } from '@/lib/search-catalog';
import { parseSearch } from '@/lib/search-query';
import { searchFilters } from '@/lib/search-filters';
import { searchResources } from '@/lib/search-resources';
import { resources, isSearchScope, type SearchCategory, type SearchCounts, type SearchResults } from '@/lib/search-options';

export const dynamic = 'force-dynamic';
export const POST = searchEndpoint(async (request, actor, enhanced) => {
  const input = await boundedJson(request, 8192);
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : null;
  const q = typeof body?.q === 'string' ? body.q.trim() : '';
  const scope = body?.scope ?? 'all';
  const mode = body?.mode ?? 'hybrid';
  if (!q || q.includes('\0') || q.length > 500 || !isSearchScope(scope) || (mode !== 'keyword' && mode !== 'hybrid')) {
    return NextResponse.json({ error: 'Unable to search: enter 1–500 characters and choose a valid search scope and mode.' }, { status: 400 });
  }
  let query;
  try { query = parseSearch(q); }
  catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
  const filters = searchFilters(query, actor);
  const selected = (category: SearchCategory) => scope === 'all' || scope === category;
  const categoryErrors: Partial<Record<SearchCategory, string>> = {};
  async function read<T>(category: SearchCategory, operation: Promise<T>, message: string) {
    try { return await operation; }
    catch { categoryErrors[category] = message; }
  }
  // A linked session can grant visibility to its project and task. Read
  // these names after the slow index call, even if the engine failed.
  const session = await read('sessions', searchSessionContent(query, filters, mode, selected('sessions'), enhanced), 'Unable to search sessions: the session index or database could not be queried.');
  const [projects, tasks, extra] = await Promise.all([
    read('projects', searchProjectTags(query, filters, selected('projects')), 'Unable to search project tags: the database could not be queried.'),
    read('tasks', searchTaskNames(query, filters, selected('tasks')), 'Unable to search task names: the database could not be queried.'),
    searchResources(actor, query, filters, scope),
  ]);
  const counts: SearchCounts = { projects: projects?.total ?? null, sessions: session?.total ?? null, all: null };
  counts.tasks = tasks?.total ?? null;
  for (const key of resources) if (extra[key]) counts[key] = extra[key].total;
  const totals = Object.entries(counts).filter(([name]) => name !== 'all').map(([,value]) => value);
  if (totals.every(n => n != null)) counts.all = totals.reduce<number>((sum,n) => sum + (n ?? 0), 0);
  const data: SearchResults = {
    counts, enhanced, projects: projects?.hits, tasks: tasks?.hits, results: session?.results, semantic: session?.semantic,
    canSearchTasks: true, sessionError: categoryErrors.sessions,
    categoryErrors: Object.keys(categoryErrors).length ? categoryErrors : undefined,
  };
  for (const key of resources) if (selected(key) && extra[key]) data[key] = extra[key].hits;
  const error = scope === 'all' ? (!projects && !tasks && !session ? 'Unable to search: all categories are unavailable.' : undefined)
    : categoryErrors[scope];
  return privateJson({ ...data, error }, error ? 503 : 200);
});
