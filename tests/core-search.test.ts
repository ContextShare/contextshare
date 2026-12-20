import { describe, expect, it } from 'vitest';
import { keywordPattern } from '../src/lib/search-options';
import { parseSearch } from '../src/lib/search-query';
import { profilePicture } from '../src/lib/oidc';
import { findPattern } from '../src/lib/page-find';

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
});

describe('literal keywords and profile pictures', () => {
  it('marks literal keywords without treating punctuation as regex or HTML', () => {
    const re = new RegExp(`(${keywordPattern('C++ [tag] c')})`, 'iu');
    expect('<b>c++</b> [TAG]'.split(re)).toEqual(['<b>', 'c++', '</b> ', '[TAG]', '']);
  });
  it('only accepts https profile pictures without embedded credentials', () => {
    expect(profilePicture('https://example.org/a')).toBe('https://example.org/a');
    for (const bad of ['javascript:alert(1)','data:text/html,test','https://user:pass@example.org', '']) expect(profilePicture(bad)).toBeNull();
  });
});
