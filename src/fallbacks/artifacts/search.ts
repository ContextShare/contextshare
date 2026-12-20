import type { SQL } from 'drizzle-orm';
import type { SearchFilters } from '@/lib/search-filters';

export function artifactResults(
  _owner: string, _account: boolean, _visible: SQL, _filters: SearchFilters, _match: (field: SQL) => SQL,
): SQL | null {
  return null;
}
