/** Private, owner-scoped UI contract. Git mirrors never become agent additions. */
export type RuleProject = {
  id: string;
  name: string;
  repository: string;
  sourceRepository?: string | null;
  mirrors: number;
  published: number;
  drafts: number;
  // Nearest binding within the selected task's authorized ancestry.
  boundBy: string | null;
  // Unlink is available only for a direct Rules association on this task.
  removable: boolean;
};
export type RuleCatalog = {
  taskId: string | null;
  projects: RuleProject[];
  // Optional suggestion, never an authorization decision.
  selected: string | null;
  delivery: boolean;
};
export type RuleRevision = {
  id: string;
  revision: number;
  title: string;
  taskId: string | null;
  kind: 'shared' | 'git' | 'addition';
  state: 'mirror' | 'draft' | 'published' | 'retired';
  text: string;
  paths: string[];
  digest: string;
  source: { repository: string; commit: string; path: string; parentCommit: string; githubId?: string } | null;
  rationale: string;
  createdAt: string;
};
export type RuleEntry = {
  // A draft leaves the previous published revision in effect.
  latest: RuleRevision;
  active: RuleRevision | null;
  match: 'shared' | 'project' | 'path' | 'task' | 'unresolved' | 'miss' | 'inactive';
  matchedPath: string | null;
};
export type RuleSelection = { projectId: string; taskId: string | null; paths: string[] | null };
export type RuleResolution = RuleSelection & {
  rules: RuleEntry[];
  // Rules section only. Append the existing task text when displaying/copying a task.
  text: string | null;
  digest: string;
  bytes: number;
  issues: string[];
};
export type RuleChange = { projectId: string; taskId: string | null } & (
  { action: 'bind' | 'unbind' } |
  { action: 'save'; id: string | null; revision: number; title: string; text: string; paths: string[]; rationale: string } |
  { action: 'publish' | 'retire'; id: string; revision: number; rationale: string }
);
export type RuleHistory = { revisions: RuleRevision[] };
export type RuleChangeResult = { ok: true; id: string | null; revision: number | null };
