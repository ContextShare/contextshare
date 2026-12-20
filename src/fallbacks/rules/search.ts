import type { SQL } from 'drizzle-orm';
import type { SearchFilters } from '@/lib/search-filters';
import type { UiActor } from '@/lib/ui-auth';

export function ruleResults(
  _actor: UiActor, _filters: SearchFilters, _match: (field: SQL) => SQL,
): SQL | null {
  return null;
}
