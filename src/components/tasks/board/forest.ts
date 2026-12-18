import type { TaskItem } from '@/lib/task-types';

export interface Forest {
  roots: TaskItem[];
  children: Map<string, TaskItem[]>;
}

/** Preserve server order within each completion group. Orphans become roots. */
export function buildForest(tasks: TaskItem[], chronological = false): Forest {
  const ids = new Set(tasks.map((t) => t.id));
  const children = new Map<string, TaskItem[]>();
  for (const t of tasks) {
    if (t.parent_id && ids.has(t.parent_id)) {
      const list = children.get(t.parent_id) ?? [];
      list.push(t);
      children.set(t.parent_id, list);
    }
  }
  const roots = tasks.filter((t) => !t.parent_id || !ids.has(t.parent_id));
  // Chronological order keeps a finished prerequisite beside its successors.
  if (!chronological) {
    for (const list of children.values()) list.sort((a,b)=>Number(a.completed)-Number(b.completed));
  }
  return { roots, children };
}

/** A collapsed row represents its entire branch, regardless of nested expansion state. */
export function visibleSessionCount(task: TaskItem, children: Forest['children'], collapsed: boolean): number {
  if (!collapsed || !children.has(task.id)) return task.session_count;

  let count = 0;
  const stack = [task];
  while (stack.length) {
    const current = stack.pop()!;
    count += current.session_count;
    for (const child of children.get(current.id) ?? []) stack.push(child);
  }
  return count;
}

/** A branch stays on the active board while any descendant is open. */
export function splitBranches(tasks:TaskItem[], chronological = false) {
  const {roots,children}=buildForest(tasks, chronological);
  const active=new Set<string>();
  const parents=new Map(tasks.map(t=>[t.id,t.parent_id]));
  for(const task of tasks) {
    if(task.completed)continue;
    let id:string|null=task.id;
    while(id && !active.has(id)) {
      active.add(id);
      id=parents.get(id) ?? null;
    }
  }
  const activeForest={roots:roots.filter(t=>active.has(t.id)),children};
  const archivedForest={roots:roots.filter(t=>!active.has(t.id)),children};
  const stack=[...activeForest.roots];
  while(stack.length){
    const t=stack.pop()!;
    active.add(t.id);
    stack.push(...children.get(t.id) ?? []);
  }
  return {activeForest,archivedForest,activeTasks:tasks.filter(t=>active.has(t.id)),archivedTasks:tasks.filter(t=>!active.has(t.id))};
}

/** Stable key for sibling reordering: same parent, or same top-level category. */
export function siblingKey(task: TaskItem): string {
  return task.parent_id ? `p:${task.parent_id}` : `t:${task.topic_id ?? ''}`;
}

/** True when `maybeDescendantId` is `ancestorId` itself or nested under it. */
export function isDescendant(tasks: TaskItem[], ancestorId: string, maybeDescendantId: string): boolean {
  const parentOf = new Map(tasks.map((t) => [t.id, t.parent_id]));
  let cursor: string | null = maybeDescendantId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor === ancestorId) return true;
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
}
