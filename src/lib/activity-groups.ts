/** Order groups by their newest member. Preserve member order (including manual task sorts). */
export function activityGroups<T>(definitions: { id: string; title: string }[], items: T[], keys: (item: T) => string[], activity: (item: T) => number) {
  const groups = new Map(definitions.map(group => [group.id, { ...group, items: [] as T[], latest: -Infinity }]));
  for (const item of items) {
    for (const id of keys(item)) {
      const group = groups.get(id);
      if (!group) continue;
      group.items.push(item);
      group.latest = Math.max(group.latest, activity(item));
    }
  }
  return [...groups.values()].sort((a, b) => b.latest - a.latest || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** Append in input order and return the new group size. */
export function appendToGroup<K, T>(groups: Map<K, T[]>, key: K, item: T) {
  const group = groups.get(key);
  if (group) return group.push(item);
  groups.set(key, [item]);
  return 1;
}

export function groupRows<T, K>(rows: readonly T[], keyOf: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) appendToGroup(groups, keyOf(row), row);
  return groups;
}

/** A null topic means Uncategorized. Group only the caller's visible rows. */
export function sessionsByTopic<T extends { topic_id: string | null }>(rows: readonly T[]) {
  return groupRows(rows, row => row.topic_id ?? null);
}
