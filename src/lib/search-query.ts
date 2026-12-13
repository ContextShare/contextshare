export const filterKeys = ['project', 'task', 'device'] as const;
export type FilterKey = typeof filterKeys[number];
export interface SearchFilter {
  key: FilterKey;
  value: string;
  exclude: boolean;
  start: number;
  end: number;
}
export interface SearchQuery {
  keywords: string;
  phrases: string[];
  filters: SearchFilter[];
  text: string;
}

const qualifier = /^(-?)(project|task|device):/i;
const quoted = /^"((?:[^"\\]|\\.)*)"(?=\s|$)/u;
const unescapeValue = (value: string) => value.replace(/\\(["\\])/g, '$1');

/** Only recognize qualifiers at token boundaries. URLs, code and unknown keys stay searchable. */
export function parseSearch(q: string): SearchQuery {
  const filters: SearchFilter[] = [];
  const phrases: string[] = [];
  const words: string[] = [];
  for (let i = 0; i < q.length;) {
    if (/\s/u.test(q[i])) { i++; continue; }
    const start = i;
    const field = qualifier.exec(q.slice(i));
    if (field) i += field[0].length;
    const rest = q.slice(i);
    const phrase = quoted.exec(rest);
    if (!phrase && rest.startsWith('"')) throw new Error('Unable to search: close the quoted value and separate terms with spaces.');
    const raw = phrase?.[0] ?? /^\S*/u.exec(rest)![0];
    const value = phrase ? unescapeValue(phrase[1]).trim() : raw;
    if (!value) throw new Error('Unable to search: enter a non-empty value after each filter or inside quotes.');
    i += raw.length;
    if (field) {
      filters.push({ key: field[2].toLowerCase() as FilterKey, exclude: !!field[1], value, start, end: i });
    } else if (phrase) phrases.push(value);
    else words.push(value);
  }
  if (filters.length + phrases.length > 16) throw new Error('Unable to search: use at most 16 filters and quoted phrases.');
  const keywords = filters.length || phrases.length ? words.join(' ') : q.trim();
  return { filters, phrases, keywords, text: [keywords, ...phrases].filter(Boolean).join(' ') };
}

/** During completion the last filter may still have an open quote or no value. */
export function pendingFilter(q: string) {
  const match = /(?:^|\s)(-?)(project|task|device):("(?:[^"\\]|\\.)*|[^\s"]*)$/iu.exec(q);
  if (!match) return null;
  const key = match[2].toLowerCase() as FilterKey;
  const stem = q.slice(0, match.index).trimEnd();
  const prefix = unescapeValue(match[3].replace(/^"/, ''));
  return { key, prefix, stem, complete(value: string) {
    return `${stem ? stem + ' ' : ''}${match[1]}${key}:"${value.replace(/["\\]/g, '\\$&')}"`;
  } };
}
