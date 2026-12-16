import type { EfficiencyMetrics, StatsOverview, StatsPage } from '@/lib/stats-overview';
import { validUsageId } from '@/lib/context-usage-contract';
import { laneInfo } from '@/components/dashboard/activity-labels';
import { utcDays } from './chart-data';

export const firstPage: StatsPage = { page: 1, limit: 10, sort: 'recent', order: 'desc' };

// The recording always spans the whole session. Only its context report
// inherits the overview window. Keep old 30-day bookmarks unchanged.
export function timelinePath(sessionId: string, days: number, taskId?: string) {
  const path = '/dashboard?session=' + encodeURIComponent(sessionId) + '&stats=1';
  const range = days === 7 || days === 90 ? '&stats_days=' + days : '';
  return path + range + (taskId ? '&stats_task=' + encodeURIComponent(taskId) : '');
}

// Distinguish a malformed filter from an intentionally unfiltered report.
export function timelineTask(query: Pick<URLSearchParams, 'getAll'>) {
  const values = query.getAll('stats_task');
  if (!values.length) return undefined;
  return values.length === 1 && validUsageId(values[0]) ? values[0] : null;
}

export function timelineDays(query: Pick<URLSearchParams, 'getAll'>): StatsOverview['days'] {
  const values = query.getAll('stats_days');
  if (values.length !== 1) return 30;
  return values[0] === '7' ? 7 : values[0] === '90' ? 90 : 30;
}

export function overviewPath(days: StatsOverview['days'], query: StatsPage) {
  const params = new URLSearchParams({ days: String(days) });
  if (query.page !== firstPage.page) params.set('page', String(query.page));
  if (query.limit !== firstPage.limit) params.set('limit', String(query.limit));
  if (query.sort !== firstPage.sort) params.set('sort', query.sort);
  if (query.sort !== firstPage.sort || query.order !== firstPage.order) params.set('order', query.order);
  return '/api/v1/stats?' + params;
}

function hasMetrics(m: EfficiencyMetrics) {
  return Number.isSafeInteger(m?.sessions) && m.sessions >= 0 &&
    Number.isSafeInteger(m.usage_events) && m.usage_events >= 0 && m.cache && m.output && m.complete &&
    m.turns && m.ttft && m.failures && m.compactions && m.waiting && m.coverage;
}

export function checkOverview(data: StatsOverview, days: StatsOverview['days'], query: StatsPage) {
  if (data.days !== days || data.sort !== query.sort || data.order !== query.order || data.limit !== query.limit ||
    !Number.isSafeInteger(data.total) || data.total < 0 ||
    data.page !== Math.min(query.page, Math.max(1, Math.ceil(data.total / query.limit))) ||
    !data.summary?.usage || !data.summary.partial || !data.summary.coverage || !data.summary.paired ||
    !hasMetrics(data.efficiency?.overall) || data.efficiency.overall.sessions !== data.total ||
    !Array.isArray(data.efficiency.projects) ||
    data.efficiency.projects.some(p => typeof p.name !== 'string' || (!p.earlier && !p.recent) ||
      (p.earlier && !hasMetrics(p.earlier)) || (p.recent && !hasMetrics(p.recent))) ||
    !Array.isArray(data.sessions) || !Array.isArray(data.actions) || data.sessions.length > data.limit ||
    data.sessions.some(row => !row.id || !row.usage || !row.partial || typeof row.title !== 'string') ||
    data.actions.some(row => !Object.prototype.hasOwnProperty.call(laneInfo, row.lane)) ||
    !Array.isArray(data.trend?.projects)) throw new Error('Invalid stats overview');
  const dates = new Set(utcDays(data.trend, days));
  const ids = new Set<string | null>();
  for (const project of data.trend.projects) {
    if (typeof project.name !== 'string' || ids.has(project.id) ||
        !Array.isArray(project.days) || project.days.length > dates.size ||
        project.days.some(row => !row.usage || !dates.has(row.day))) throw new Error('Invalid daily stats');
    ids.add(project.id);
  }
}
