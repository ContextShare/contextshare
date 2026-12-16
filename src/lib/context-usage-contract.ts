export const contextKinds = ['L1', 'list', 'detail', 'history', 'search'] as const;
export const contextLevels = ['L1', 'L2', 'L3', 'direct'] as const;
export type ContextKind = typeof contextKinds[number];
export type ContextLevel = typeof contextLevels[number];
export type ContextWarning = 'breadth' | 'volume' | 'share';
export const warningPageSize = 5;

export function validUsageId(id: string) {
  return id !== '.' && id !== '..' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id);
}

export type ContextWarningRow = {
  session_id: string;
  title: string;
  last_external_at: string;
  read_tasks: number;
  read_sessions: number;
  content_bytes: number;
  external_content_bytes: number;
  reasons: ContextWarning[];
};

// Apply these independently to each home session over the selected window.
// These are inspection prompts. They never affect retrieval permissions.
export const contextThresholds = {
  otherTasks: 5,
  otherSessions: 5,
  otherTaskBytes: 256 * 1024,
  shareMinimumBytes: 32 * 1024,
  sharePercent: 50,
} as const;

type Count = {requests: number; bytes: number};
export type BootstrapUsage = Count & {
  history: number;
  last_history_at: string | null;
  rules_only: number;
  unchanged: number;
  full_bytes: number;
  history_saved_bytes: number;
  rules_saved_bytes: number;
};
export type ContextUsage = Count & {
  days: number;
  status: 'unmeasured' | 'measured' | 'warning';
  reasons: ContextWarning[];
  legacy_requests: number;
  l1: BootstrapUsage | null;
  content_reads: number;
  content_sessions: number;
  content_bytes: number;
  external_content_bytes: number;
  other_task_bytes: number;
  other_session_bytes: number;
  other_tasks: number;
  other_sessions: number;
  home_sessions: number;
  warning_sessions: number;
  warning_page?: {page: number; items: ContextWarningRow[]};
  by_kind: Array<Count & {kind: ContextKind}>;
  by_level: Array<Count & {level: ContextLevel}>;
};
