export type TaskStatus = 'planned' | 'active' | 'blocked' | 'completed' | 'unclassified';
export type ReferenceType = 'inherited_brief' | 'cited_decision' | 'source_session' | 'dependency' | 'linked_session';
export type BranchTask = {
  id: string;
  title?: string;
  parent_id?: string | null;
  status?: TaskStatus | null;
  completed?: boolean;
};
export type BranchReference = {
  from: string;
  to: string;
  type: ReferenceType;
  revision?: number | null;
};
export type BranchNode = {
  id: string;
  title: string;
  parent_id: string | null;
  status: TaskStatus;
  depth: number;
  x: number;
  y: number;
};
export type BranchLayout = {
  roots: string[];
  nodes: BranchNode[];
  hierarchy: Array<{ from: string; to: string; type: 'parent' }>;
  references: Required<BranchReference>[];
  counts: Record<TaskStatus | 'total', number>;
};

export function layoutBranches(tasks: readonly BranchTask[], references?: readonly BranchReference[]): BranchLayout;
