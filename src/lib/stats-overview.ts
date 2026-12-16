import type { Lane } from '@/lib/stats/activity.mjs';
import type { Usage } from '@/lib/stats/timeline.mjs';

/** A bounded, private read of existing PCP core records. All durations are milliseconds. */
export type SessionInsight = {
  id: string;
  title: string;
  project_name: string | null;
  last_active: string;
  elapsed_ms: number | null;
  timed_ms: number | null;
  unmeasured_ms: number | null;
  wait_ms: number | null;
  tools: number | null;
  failures: number | null;
  retries: number | null;
  usage: Usage;
};

export type ActionInsight = {
  lane: Lane;
  count: number;
  timed: number;
  duration_ms: number | null;
};

export const statsSorts = ['recent','timed','waiting','tokens','failures','retries','tools','title'] as const;
export type StatsSort = typeof statsSorts[number];
export type StatsPage = {
  page: number;
  limit: 10 | 25 | 50;
  sort: StatsSort;
  order: 'asc' | 'desc';
};
export type StatsSummary = {
  timed_ms: number | null;
  wait_ms: number | null;
  usage: Usage;
  coverage: Record<keyof Usage | 'timed' | 'waiting', number>;
  paired: { timed_ms: number | null; wait_ms: number | null; count: number };
};
export type ProjectTrend = {
  id: string | null;
  name: string;
  days: Array<{ day: string; usage: Usage }>;
};
export type StatsOverview = StatsPage & {
  days: 7 | 30 | 90;
  total: number;
  summary: StatsSummary;
  trend: { start_day: string; end_day: string; projects: ProjectTrend[] };
  has_more: boolean;
  sessions: SessionInsight[];
  actions: ActionInsight[];
};
