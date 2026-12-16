import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPattern } from '../src/lib/page-find';
import { dashboardsUrl, indexCounts, indexOperations } from '../src/lib/search-index';
import { os } from '../search/client';
import config from '../search/config.json';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('local page find', () => {
  it('matches literal punctuation, Unicode and split whitespace without parsing search syntax', () => {
    const match = (input: string, q: string) => input.match(findPattern(q)!) ?? [];
    expect(match('A[b].* and a[b].*', 'a[b].*')).toEqual(['A[b].*','a[b].*']);
    expect(match('café\n 東京', 'CAFÉ 東京')).toEqual(['café\n 東京']);
    expect(match('Project:alpha + $1 (ok)', 'project:alpha + $1 (ok)')).toHaveLength(1);
    expect(findPattern('   ')).toBeNull();
    expect(findPattern('x'.repeat(501))).toBeNull();
  });
});

describe('index operations', () => {
  const { index } = config;
  const admin = {kind: 'user' as const, userId: 'owner', displayName: 'Owner', isAdmin: true};
  const health = {
    timed_out: false, status: 'red', cluster_name: 'private',
    indices: {other: {status: 'green'}, [index]: {
      status: 'yellow', number_of_shards: 3, number_of_replicas: 2, active_shards: 5, unassigned_shards: 4,
    }},
  };
  const stats = {
    _shards: {failed: 0}, _all: {primaries: {docs: {count: 92}}},
    indices: {other: {total: {search: {query_total: 100}}}, [index]: {
      primaries: {docs: {count: 11, deleted: 3}, indexing: {index_total: 14}, search: {query_total: 12}},
      total: {docs: {count: 33}, indexing: {index_total: 42}, search: {query_total: 28}, store: {size_in_bytes: 512}},
    }},
  };
  const setup = () => {
    vi.stubEnv('PCP_SEARCH_URL', 'http://search.test');
    vi.stubEnv('PCP_TEST_SEARCH_INDEX', '');
  };

  it('never probes for nonadmins, break-glass credentials, or an unconfigured server', async () => {
    setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await indexOperations({...admin, isAdmin: false})).toBeUndefined();
    expect(await indexOperations({kind: 'break_glass', userId: 'admin', displayName: 'Break-glass admin',
      isAdmin: true})).toBeUndefined();
    vi.stubEnv('PCP_SEARCH_URL', '');
    expect(await indexOperations(admin)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('issues only filtered read requests for the fixed index and projects the correct shard groups', async () => {
    setup();
    const fetch = vi.fn(async (url: string, _init: RequestInit) =>
      Response.json(url.includes('/_cluster/health/') ? health : stats));
    vi.stubGlobal('fetch', fetch);
    expect(await indexOperations(admin)).toEqual({
      health: 'yellow', active_shards: 5, total_shards: 9, unassigned_shards: 4, store_bytes: 512,
      documents: 11, deleted_documents: 3, search_queries: 28, index_operations: 14,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname).sort()).toEqual([
      '/_cluster/health/' + index, '/' + index + '/_stats/docs,store,search,indexing',
    ]);
    for (const [url, init] of fetch.mock.calls) {
      const {origin, searchParams} = new URL(url);
      expect(origin).toBe('http://search.test');
      expect(init).toMatchObject({redirect: 'error', method: 'GET', cache: 'no-store', body: undefined});
      expect(searchParams.get('level')).toBe('indices');
      expect(searchParams.get('expand_wildcards')).toBe('none');
      const paths = searchParams.get('filter_path')!.split(',');
      const isHealth = url.includes('/_cluster/');
      expect(paths.shift()).toBe(isHealth ? 'timed_out' : '_shards.failed');
      const fields = isHealth ? ['status', 'number_of_shards', 'number_of_replicas', 'active_shards', 'unassigned_shards']
        : ['primaries.docs.count', 'primaries.docs.deleted', 'primaries.indexing.index_total',
          'total.store.size_in_bytes', 'total.search.query_total'];
      expect(paths.sort()).toEqual(fields.map(field => 'indices.' + index + '.' + field).sort());
    }
  });

  it('keeps independent readings when the other request fails and never substitutes other indices', async () => {
    setup();
    for (const failure of [
      () => new Response('private', {status: 403}),
      () => Response.json({...health, timed_out: true}),
      () => Response.json({...health, indices: {other: health.indices[index]}}),
    ]) {
      vi.stubGlobal('fetch', async (url: string) => url.includes('/_cluster/') ? failure() : Response.json(stats));
      expect(await indexOperations(admin)).toEqual({
        health: null, active_shards: null, total_shards: null, unassigned_shards: null,
        store_bytes: 512, documents: 11, deleted_documents: 3, search_queries: 28, index_operations: 14,
      });
    }
    for (const failure of [
      () => { throw new Error('private'); },
      () => Response.json({...stats, _shards: {failed: 1}}),
      () => Response.json({...stats, indices: {other: stats.indices[index]}}),
    ]) {
      vi.stubGlobal('fetch', async (url: string) => url.includes('/_cluster/') ? Response.json(health) : failure());
      expect(await indexOperations(admin)).toEqual({
        health: 'yellow', active_shards: 5, total_shards: 9, unassigned_shards: 4,
        store_bytes: null, documents: null, deleted_documents: null, search_queries: null, index_operations: null,
      });
    }
  });

  it('keeps valid zeroes and drops malformed or unsafe fields individually', async () => {
    setup();
    vi.stubGlobal('fetch', async (url: string) => url.includes('/_cluster/') ? Response.json({
      timed_out: false, indices: {[index]: {status: 'private', number_of_shards: 2,
        number_of_replicas: Number.MAX_SAFE_INTEGER, active_shards: -1, unassigned_shards: 0}},
    }) : Response.json({_shards: {failed: 0}, indices: {[index]: {
      primaries: {docs: {count: '9', deleted: 0}, indexing: {index_total: 0.5}},
      total: {store: {size_in_bytes: Number.MAX_SAFE_INTEGER + 1}},
    }}}));
    expect(await indexOperations(admin)).toEqual({
      health: null, active_shards: null, total_shards: null, unassigned_shards: 0,
      store_bytes: null, documents: null, deleted_documents: 0, search_queries: null, index_operations: null,
    });
  });
});

describe('safe index coverage', () => {
  const ok = {
    timed_out: false, _shards: {failed: 0}, hits: {total: {value: 1, relation: 'eq'}},
    aggregations: {ready: {doc_count: 1}, messages: {value: 2}},
  };

  it('requests counts only and constrains both document and session IDs', async () => {
    const fetch = vi.fn(async (_url: string, request: RequestInit) => {
      const query = JSON.parse(String(request.body));
      expect(query).toMatchObject({size: 0, _source: false, track_total_hits: true,
        query: {bool: {filter: [{terms: {sid: ['mine']}}, {ids: {values: ['mine']}}]}},
        aggs: {messages: {value_count: {field: 'messages.ordinal'}}, ready: {filter: {term: {ready: true}}}},
      });
      expect(request.redirect).toBe('error');
      return Response.json({...ok, cluster_name: 'private', took: 99});
    });
    vi.stubGlobal('fetch', fetch);
    expect(await indexCounts(['mine'])).toEqual({sessions: 1, messages: 2, ready: 1});
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('probes even an empty scope with match_none and rejects incomplete or inconsistent counts', async () => {
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body)).query).toEqual({match_none: {}});
      return Response.json({...ok, hits: {total: {value: 0, relation: 'eq'}},
        aggregations: {ready: {doc_count: 0}, messages: {value: 0}}});
    });
    expect(await indexCounts([])).toEqual({sessions: 0, messages: 0, ready: 0});
    for (const override of [
      {timed_out: true}, {_shards: {failed: 1}}, {hits: {total: {value: 1, relation: 'gte'}}},
      {hits: {total: {value: 2, relation: 'eq'}}}, {aggregations: {}},
      {aggregations: {...ok.aggregations, ready: {doc_count: 2}}},
      {aggregations: {...ok.aggregations, messages: {value: -1}}},
    ]) {
      vi.stubGlobal('fetch', async () => Response.json({...ok, ...override}));
      await expect(indexCounts(['mine'])).rejects.toThrow();
    }
  });

  it('only exposes an explicitly configured clean HTTPS dashboard link to signed-in admins', () => {
    const admin = {kind: 'user' as const, userId: 'mine', displayName: 'Owner', isAdmin: true};
    for (const value of ['', 'http://dash.test', 'https://u:p@dash.test', 'javascript:alert(1)',
      'https://dash.test/?key=secret', 'https://dash.test/#token']) {
      vi.stubEnv('PCP_SEARCH_DASHBOARDS_URL', value);
      expect(dashboardsUrl(admin)).toBeUndefined();
    }
    vi.stubEnv('PCP_SEARCH_DASHBOARDS_URL', 'https://dash.test/app/');
    expect(dashboardsUrl(admin)).toBe('https://dash.test/app/');
    expect(dashboardsUrl({...admin, isAdmin: false})).toBeUndefined();
    expect(dashboardsUrl({kind: 'break_glass', userId: 'admin', displayName: 'Break-glass admin', isAdmin: true})).toBeUndefined();
  });

  it('prevents a Jenkins-only index from being routed to a different server', async () => {
    const fixture = 'pcp-approval-23-41-search';
    vi.stubEnv('PCP_BUILD_TARGET', 'jenkins-ci');
    vi.stubEnv('PCP_TEST_SEARCH_INDEX', fixture);
    vi.stubEnv('PCP_SEARCH_URL', 'http://wrong.test:9200');
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    expect(() => os('/_search', 'POST', {})).toThrow();
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('PCP_SEARCH_URL', 'http://' + fixture + ':9200');
    await os('/_search', 'POST', {});
    expect(fetch).toHaveBeenCalledWith('http://' + fixture + ':9200/' + fixture + '/_search', expect.anything());
  });
});
