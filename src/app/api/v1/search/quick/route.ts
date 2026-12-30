import { NextResponse } from 'next/server';
import { boundedJson } from '@/lib/bounded-body';
import { searchEndpoint } from '@/lib/search-access';
import { parseSearch } from '@/lib/search-query';
import { searchFilters } from '@/lib/search-filters';
import { searchResources } from '@/lib/search-resources';
import { resources, type SearchHit } from '@/lib/search-options';
import { searchProjectTags, searchTaskNames, searchSessionContent } from '@/lib/search-catalog';
import { quickSearch } from '@features/search/engine';

export const dynamic = 'force-dynamic';

export const POST = searchEndpoint(async (request, actor, enhanced) => {
  const input = await boundedJson(request, 8192);
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : null;
  const q = typeof body?.q === 'string' ? body.q.trim() : '';
  if (request.nextUrl.search || !body || !q || q.length > 500 || q.includes('\0') || Object.keys(body).length !== 1) {
    return NextResponse.json({error: 'Enter 1–500 characters for a quick search.'}, {status: 400});
  }
  let query;
  try { query = parseSearch(q); }
  catch { return NextResponse.json({results: [], limited: false, enhanced}); }
  const filters = searchFilters(query, actor);
  // Reuse the same providers as full results. Never send private result fields
  // or excerpts to the navbar. Quotes and filters must survive quick lookup.
  const indexed = enhanced && !query.filters.length && !query.phrases.length
    ? await quickSearch(actor, q).catch(() => null) : null;
  const fallback = indexed ? undefined : await searchSessionContent(query, filters, 'keyword', true, false);
  const sessionHits = indexed?.results ?? (fallback?.results ?? []).map(({id,title}) => ({id,title}));
  const [projects, tasks, extra] = await Promise.all([
    searchProjectTags(query, filters), searchTaskNames(query, filters), searchResources(actor, query, filters, 'all', 3),
  ]);
  const groups: SearchHit[][] = [sessionHits.slice(0,5)];
  let limited = !!indexed?.limited || sessionHits.length > 5;
  for (const key of ['projects', 'tasks', ...resources] as const) {
    const section = key === 'projects' ? projects : key === 'tasks' ? tasks : extra[key];
    if (!section) continue;
    if (section.total > 3) limited = true;
    groups.push((section.hits ?? []).slice(0,3).map(hit => ({
      id: hit.id, title: hit.title, category: key,
      href: 'href' in hit ? hit.href as string : key === 'projects'
        ? '/projects/' + encodeURIComponent(hit.id) : '/tasks/' + encodeURIComponent(hit.id),
    })));
  }
  const results = Array.from({length: 5}, (_,i) => groups.flatMap(group => group[i] ? [group[i]] : [] )).flat();
  return NextResponse.json({results, limited, enhanced});
});
