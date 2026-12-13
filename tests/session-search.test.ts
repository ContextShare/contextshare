import { describe, expect, it, vi, afterEach } from 'vitest';
import { searchSessions, mergeRanks, lexicalSessionQuery } from '../src/lib/session-search';
import { keywordPattern } from '../src/lib/search-options';
import { parseSearch, pendingFilter } from '../src/lib/search-query';
import { passages } from '../search/indexer';
import { profilePicture } from '../src/lib/oidc';

afterEach(() => vi.unstubAllGlobals());
describe('search syntax', () => {
  it('separates fields, exclusions and required phrases from searchable code', () => {
    const q = String.raw`Project:pcp task:"Fix \"login\"" C++ -device:mac "token expired" https://site.test`;
    const parsed = parseSearch(q);
    expect(parsed.keywords).toBe('C++ https://site.test');
    expect(parsed.phrases).toEqual(['token expired']);
    expect(parsed.filters.map(f => [f.key, f.value, f.exclude])).toEqual([
      ['project', 'pcp', false], ['task', 'Fix "login"', false], ['device', 'mac', true],
    ]);
    expect(parsed.filters.map(f => q.slice(f.start, f.end))).toEqual(['Project:pcp', String.raw`task:"Fix \"login\""`, '-device:mac']);
    expect(parseSearch('unknown:value  grep:foo').keywords).toBe('unknown:value  grep:foo');
    expect(parseSearch('"project:a"').filters).toEqual([]);
  });
  it.each(['project:', 'device:""', 'task:"missing', '"foo"bar', 'task:a '.repeat(17)])('rejects %s', q => {
    expect(() => parseSearch(q)).toThrow(/Unable to search/);
  });
  it('round-trips quoted completions while preserving the rest of the query', () => {
    const pending = pendingFilter('note project:pcp -task:"Fix lo')!;
    expect(pending.prefix).toBe('Fix lo');
    const query = parseSearch(pending.complete('Fix login "flow"'));
    expect(query.keywords).toBe('note');
    expect(query.filters[1]).toMatchObject({ key: 'task', exclude: true, value: 'Fix login "flow"' });
  });
  it('does not let vector-only matches bypass required phrases', async () => {
    const fetch = vi.fn(async () => Response.json({ hits: { hits: [], total: { value: 0, relation: 'eq' } } }));
    vi.stubGlobal('fetch', fetch);
    await searchSessions('help', ['a'], 'hybrid', true, ['login failed']);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/_search$/), expect.objectContaining({
      body: expect.stringContaining('"query":"login failed","type":"phrase"'),
    }));
  });
});

describe('private session search', () => {
  it('marks literal keywords without treating punctuation as regex or HTML', () => {
    const re = new RegExp(`(${keywordPattern('C++ [tag] c')})`, 'iu');
    expect('<b>c++</b> [TAG]'.split(re)).toEqual(['<b>', 'c++', '</b> ', '[TAG]', '']);
  });
  it('includes late transcript content and empty sessions', () => {
    const parts = passages({title:'Example',summary:'',messages:[{content:'字'.repeat(9000)+'TAIL'}]});
    expect(parts.at(-1)).toContain('TAIL');
    expect(passages({title:'Empty',summary:'',messages:[]})).toEqual(['title: Empty | text: Empty']);
  });
  it('deduplicates hits and rewards agreement between lexical and semantic ranking', () => {
    const hit = (_id: string) => ({_id});
    expect(mergeRanks([[hit('a'),hit('b')],[hit('c'),hit('b')]])).toEqual(['b','a','c']);
  });
  it('skips upstream requests for an empty visibility set', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await searchSessions('example', [])).ids).toEqual([]); expect(fetch).not.toHaveBeenCalled();
  });
  it('shares a keyword predicate with count-only callers, including an empty ACL', () => {
    expect(lexicalSessionQuery('example', [])).toEqual({ match_none: {} });
    expect(lexicalSessionQuery('example', ['mine'])).toEqual({ bool: { filter: [{terms:{sid:['mine']}}],
      must: [{multi_match:{query:'example',fields:['title^4','summary^2','messages.content']}}] } });
  });
  it('filters both branches and counts related hits only when absent from the full lexical set', async () => {
    const allowed = ['mine', 'related', 'keyword-on-another-page'];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      if (url.endsWith('/api/embed')) return Response.json({embeddings:[Array(768).fill(0.1)]});
      if (request.query.nested) {
        expect(request.query.nested.query.knn['passages.vector'].filter).toEqual({terms:{sid:allowed}});
        return Response.json({hits:{hits:[{_id:'related'},{_id:'keyword-on-another-page'},{_id:'forbidden'}]}});
      }
      expect(request.query).toEqual(lexicalSessionQuery('example', allowed));
      expect(request.track_total_hits).toBe(true);
      expect(request.aggs.overlap.filter.terms.sid).toEqual(['related','keyword-on-another-page']);
      return Response.json({hits:{total:{value:2,relation:'eq'},hits:[{_id:'mine'}]}, aggregations:{overlap:{doc_count:1}}});
    });
    vi.stubGlobal('fetch', fetch);
    expect(await searchSessions('example', allowed)).toEqual({ids:['mine','related','keyword-on-another-page'],total:3,semantic:true});
  });
  it('keeps the full exact keyword total when inference fails', async () => {
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/api/embed') ? new Response('',{status:503})
      : Response.json({hits:{hits:[{_id:'a'}],total:{value:10123,relation:'eq'}}}));
    expect(await searchSessions('hello')).toEqual({ids:['a'],total:10123,semantic:false});
  });
  it.each([
    { hits: { total: { relation: 'gte', value: 10000 }, hits: [] } },
    { hits: { hits: [] } },
    { hits: { total: { relation: 'eq', value: 0 }, hits: [] }, timed_out: true },
    { hits: { total: { relation: 'eq', value: 0 }, hits: [] }, _shards: { failed: 1 } },
  ])('never reports a partial or missing total as exact', async body => {
    vi.stubGlobal('fetch', async () => Response.json(body));
    await expect(searchSessions('hello', undefined, 'keyword')).rejects.toThrow();
  });
  it('only accepts https profile pictures without embedded credentials', () => {
    expect(profilePicture('https://example.org/a')).toBe('https://example.org/a');
    for (const bad of ['javascript:alert(1)','data:text/html,test','https://user:pass@example.org', '']) expect(profilePicture(bad)).toBeNull();
  });
});
