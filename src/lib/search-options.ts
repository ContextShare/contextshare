export const resources = ['approvals', 'rules', 'artifacts', 'stats', 'messaging'] as const;
export const searchScopes = ['all', 'projects', 'tasks', 'sessions', ...resources] as const;
export type SearchScope = typeof searchScopes[number];
export type SearchMode = 'keyword' | 'hybrid';
export const scopeLabels: Record<SearchScope, string> = {
  all: 'All results', projects: 'Project tags', tasks: 'Task names', sessions: 'Session content',
  approvals: 'Approvals', rules: 'Rules', artifacts: 'Artifacts', stats: 'Stats', messaging: 'Messaging',
};
export function isSearchScope(value: unknown): value is SearchScope {
  return searchScopes.some(scope => scope === value);
}
export interface SearchHit { href?: string; category?: SearchCategory; id: string; title: string; snippet?: string | null; device?: string | null }
export type IndexCounts = {sessions: number; messages: number; ready: number};
export type IndexOperations = {
  health: 'green' | 'yellow' | 'red' | null;
  active_shards: number | null;
  total_shards: number | null;
  unassigned_shards: number | null;
  store_bytes: number | null;
  documents: number | null;
  deleted_documents: number | null;
  search_queries: number | null;
  index_operations: number | null;
};
export type SearchStatus = {
  state: 'available' | 'unconfigured' | 'unavailable';
  checked_at: string;
  limited: boolean;
  visible: {sessions: number; messages: number};
  indexed: IndexCounts | null;
  operations?: IndexOperations;
  dashboards_url?: string;
};
export type SearchCategory = Exclude<SearchScope, 'all'>;
// A missing task count is unauthorized; null is an authorized but unavailable count.
export type SearchCounts = Record<'all' | 'projects' | 'sessions', number | null> & Partial<Record<SearchCategory, number | null>>;
export interface SearchResults {
  enhanced: boolean;
  approvals?: SearchHit[];
  rules?: SearchHit[];
  artifacts?: SearchHit[];
  stats?: SearchHit[];
  messaging?: SearchHit[];
  counts: SearchCounts;
  categoryErrors?: Partial<Record<SearchCategory, string>>;
  projects?: SearchHit[];
  tasks?: SearchHit[];
  results?: SearchHit[]; // Existing session search response key.
  semantic?: boolean;
  sessionError?: string;
  canSearchTasks: boolean;
}

/** Literal terms, longest first so a shorter prefix doesn't mask a longer hit. */
export function keywordPattern(q: string, indexedWords = false) {
  const terms = q.trim().split(/\s+/u).filter(Boolean);
  // The session index also tokenizes compound names (e.g. foo-bar).
  if (indexedWords) terms.push(...(q.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []));
  return [...new Set(terms)].sort((a, b) => b.length - a.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}
