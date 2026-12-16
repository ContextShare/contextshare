export type ForestTask = {
  id: string;
  title: string;
  parent_id: string | null;
  completed: boolean;
  session_count: number;
  projects: Array<{id: string; name: string}>;
  updated_at: string;
};

export type ForestReference = {
  from: string;
  to: string;
  type: 'inherited_brief' | 'source_session' | 'dependency' | 'cited_decision' | 'linked_session';
  revision: number | null;
};

export type StatsForest = { tasks: ForestTask[]; references: ForestReference[] };
