// A signal from directly attached sessions at the time of the forest read.
// Task completion and the owner's verified review remain independent.
export type ForestHealth = 'working' | 'turn_complete' | 'interrupted' | 'failed' | 'stale' | 'unmeasured';

export type ForestTask = {
  legacy?: true;
  id: string;
  title: string;
  parent_id: string | null;
  completed: boolean;
  session_count: number;
  // Only admins can distinguish an empty task from excluded bindings.
  binding?: {direct: number; unowned: number; archived: number; group: number; key_elsewhere: boolean};
  round_count: number | null;
  health: ForestHealth;
  projects: Array<{id: string; name: string}>;
  updated_at: string;
};

export type ForestReference = {
  from: string;
  to: string;
  type: 'inherited_brief' | 'source_session' | 'dependency' | 'cited_decision' | 'linked_session' | 'task_bridge';
  revision: number | null;
};

export type StatsForest = { tasks: ForestTask[]; references: ForestReference[] };
