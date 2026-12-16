export type RuleTask = { id: string; parentId: string | null; title: string; completed: boolean };
export type TaskNode = { task: RuleTask; matches: boolean; children: TaskNode[] };

// Resolve links only against the freshly authorized tree. The selected task
// may itself be a folder, whose own prompt is a leaf inside that disclosure.
export function linkedTaskPath(tasks: readonly RuleTask[], ids: readonly string[]): string[] | null {
  if (ids.length !== 1 || !ids[0] || ids[0].length > 256 || ids[0].includes('\0')) return null;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const path: string[] = [];
  let id: string | null = ids[0];
  while (id !== null) {
    const task: RuleTask | undefined = byId.get(id);
    if (!task || path.length >= 32 || path.includes(id)) return null;
    path.push(id);
    id = task.parentId;
  }
  return path;
}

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
