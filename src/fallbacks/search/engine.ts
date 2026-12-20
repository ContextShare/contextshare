import type { SearchMode } from '@/lib/search-options';
import type { UiActor } from '@/lib/ui-auth';

// A null provider result requests an authorized lookup in PostgreSQL.
export async function searchSessions(
  _query: string, _allowed: string[], _mode?: SearchMode, _includeHits?: boolean, _phrases?: string[],
): Promise<{ids: string[]; semantic: boolean; total: number} | null> {
  return null;
}

export async function quickSearch(_actor: UiActor, _query: string):
  Promise<{results: {id: string; title: string}[]; limited: boolean} | null> {
  return null;
}
