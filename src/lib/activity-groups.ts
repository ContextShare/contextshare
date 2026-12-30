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

/** Group the caller's visible rows in input order. A null topic means Uncategorized. */
export function sessionsByTopic<T extends { topic_id: string | null }>(rows: readonly T[]) {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) {
    const key = row.topic_id ?? null;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}
