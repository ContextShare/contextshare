import { standalone } from './component-mode';
import { sql } from 'drizzle-orm';
import { db } from './db';
import type { LifecycleTx } from './session-writer-lock';
import { componentIds, type ComponentId, type ComponentSettings } from './component-contract';

const switches: Record<ComponentId, string> = {
  contextapproval: 'PCP_APPROVAL_ENABLED',
  contextartifacts: 'PCP_ARTIFACTS_ENABLED',
  contextrules: 'PCP_RULES_ENABLED',
  contextsearch: 'PCP_SEARCH_ENABLED',
  contextstats: 'PCP_STATS_ENABLED',
};

export function componentAvailable(id: ComponentId): boolean {
  return !standalone && componentIds.includes(id) && process.env[switches[id]] !== 'false';
}

function preference(values: unknown, id: ComponentId): boolean {
  return (values as Partial<Record<ComponentId, boolean>> | null)?.[id] !== false;
}

// This is a feature gate. Callers still authorize access to the underlying data.
// Within a transaction, serialize a gated operation with preferences PATCH.
export async function componentEnabled(id: ComponentId, userId: string, tx?: LifecycleTx): Promise<boolean> {
  if (!componentAvailable(id) || !userId) return false;
  const [row] = await (tx ?? db).execute<{ component_preferences: unknown }>(sql`
    SELECT component_preferences FROM users WHERE id = ${userId} ${tx ? sql`FOR SHARE` : sql``}`);
  return !!row && preference(row.component_preferences, id);
}

export function componentSettings(values?: unknown, editable = false): ComponentSettings {
  return {
    editable,
    components: componentIds.map(id => {
      const available = componentAvailable(id);
      const preferred = preference(values, id);
      return { id, available, preferred, enabled: available && preferred };
    }),
  };
}
