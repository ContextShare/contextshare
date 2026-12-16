import type { Lane } from '@/lib/stats/activity.mjs';
import type { Usage } from '@/lib/stats/timeline.mjs';

/** A bounded, private read of existing PCP core records. All durations are milliseconds. */
export type SessionInsight = {
  id: string;
  title: string;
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

export type StatsOverview = {
  days: 7 | 30 | 90;
  limit: number;
  has_more: boolean;
  sessions: SessionInsight[];
  actions: ActionInsight[];
};
