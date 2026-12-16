export type RuleTask = { id: string; parentId: string | null; title: string; completed: boolean };
export type TaskNode = { task: RuleTask; matches: boolean; children: TaskNode[] };

// Keep the ancestors of a matching task. A missing parent, invalid cycle or
// excessive depth must never hide an otherwise selectable task or recurse
// without bound. The prompt endpoint separately rejects invalid lineages.
export function taskForest(tasks: readonly RuleTask[], query: string): TaskNode[] {
  const filter = query.trim().toLowerCase();
  const byId = new Map<string, TaskNode>();
  for (const task of tasks) {
    const matches = !filter || task.title.toLowerCase().includes(filter) || task.id.toLowerCase().includes(filter);
    byId.set(task.id, { task, matches, children: [] });
  }
  const roots: TaskNode[] = [];
  const visible = new Set<TaskNode>();
  for (const node of byId.values()) {
    if (!node.matches) continue;
    let current: TaskNode | undefined = node;
    while (current && !visible.has(current)) {
      visible.add(current);
      current = current.task.parentId ? byId.get(current.task.parentId) : undefined;
    }
  }
  for (const node of byId.values()) {
    if (!visible.has(node)) continue;
    const parent = node.task.parentId ? byId.get(node.task.parentId) : undefined;
    let ancestor = parent;
    for (let depth = 1; ancestor && depth < 32; depth++) {
      ancestor = ancestor.task.parentId ? byId.get(ancestor.task.parentId) : undefined;
    }
    if (!parent || ancestor) roots.push(node);
    else parent.children.push(node);
  }
  return roots;
}
