import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPattern } from '../src/lib/page-find';
import { dashboardsUrl, indexCounts } from '../src/lib/search-index';
import { os } from '../search/client';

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
