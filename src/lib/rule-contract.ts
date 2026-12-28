export type Home = { id: string; ownerUserId: string | null; taskId: string | null; projectId: string | null };
export type RuleReader = {
  owner: string; tokenHash: string; scopeHash: string; policy: { id: string; revision: number } | null;
};
export type DeliveredRules = {
  status: 'ready' | 'paths_required' | 'blocked';
  digest: string;
  conditional: boolean;
  text: string | null;
  candidates?: Array<{
    key: string; title: string; condition: string; revision: number;
    scope?: 'global' | 'project' | 'task'; checked?: boolean; needsPaths?: boolean;
    paths: string[]; decision: 'apply' | 'skip' | 'pending'; overrideUntil?: string;
  }>;
  issues: string[];
};
