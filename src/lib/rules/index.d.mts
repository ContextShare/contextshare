export type RuleRef = { id: string; revision: number };
type Binding = RuleRef & { projectId: string };
type Override = { projectId: string; winner: RuleRef; loser: RuleRef; reviewId: string };

export interface RuleNode extends RuleRef {
  projectId: string | null;
  status: string;
  source: string;
  mandatory: boolean;
  text: string;
  paths?: string[];
  children?: RuleRef[];
  conflictsWith?: string[];
}

export interface RuleInput {
  projectId: string;
  nodes: RuleNode[];
  bindings: Binding[];
  paths?: string[] | null;
  maxBytes?: number;
  overrides?: Override[];
}

export interface RulePreview {
  ready: boolean;
  text: string | null;
  bytes: number;
  requiredBytes: number;
  digest: string;
  matched: Array<RuleRef & {
    reason: 'shared' | 'project' | 'path';
    path: string | null;
    source: string;
    mandatory: boolean;
    reserved: boolean;
  }>;
  skipped: Array<RuleRef & (
    { reason: 'parent-unmatched' | 'path-miss' | 'budget' } |
    { reason: 'overridden'; by: RuleRef; reviewId: string }
  )>;
  unresolved: Array<
    { reason: 'unbound-project' } |
    { reason: 'mandatory-overflow'; requiredBytes: number; maxBytes: number } |
    (RuleRef & { reason: 'unknown-paths' | 'unavailable-revision' }) |
    (Omit<Override, 'projectId'> & { reason: 'stale-override' })
  >;
  conflicts: Array<
    (RuleRef & { reason: 'cycle' }) |
    { reason: 'revision-conflict' | 'review-required' | 'ambiguous-override' | 'mandatory-override'; left: RuleRef; right: RuleRef }
  >;
  manifest: {
    version: 1;
    input: Required<Omit<RuleInput, 'nodes'>>;
    revisions: Array<RuleRef & { sha256: string }>;
    order: RuleRef[];
    textSha256: string | null;
  };
}

export function previewRules(input: RuleInput): RulePreview;
