import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EfficiencyMetrics, StatsOverview } from '../src/lib/stats-overview';
import { Overview } from '../src/components/stats/overview';
import { checkOverview, firstPage, overviewPath, timelineDays, timelinePath, timelineTask } from '../src/components/stats/query';
import { axisStep, linePath, projectLines, sectors, share, sumMeasured, utcDays } from '../src/components/stats/chart-data';
import { estimateCost, figures } from '../src/components/stats/efficiency-data';

const usage = { total: 100, input: 75, cached: 60, output: 25, reasoning: 10 };
const missing = { total: null, input: null, cached: null, output: null, reasoning: null };
const noGaps = { missing_total: 0, total_without_pair: 0, input_without_output: 0,
  output_without_input: 0, cached_without_input: 0, reasoning_without_output: 0 };

function sample(): StatsOverview {
  const overall: EfficiencyMetrics = {
    sessions: 11, usage_events: 1, cache: {count: 1, input: 75, cached: 60}, output: {count: 1, tokens: 25},
    complete: {count: 1, fresh: 15, cached: 60, output: 25},
    turns: {reported: 3, count: 2, p50_ms: 400, p95_ms: 760},
    ttft: {reported: 1, count: 1, p50_ms: 150, p95_ms: 150},
    failures: {reported: 2, known: 1, count: 0}, compactions: {count: null, sessions: 0},
    waiting: {count: 1, timed_ms: 1000, wait_ms: 1000},
    coverage: {count: 2, elapsed_ms: 1250, unmeasured_ms: 50},
  };
  return {
    ...firstPage, days: 7, total: 11, page: 2, has_more: false,
    efficiency: {overall, projects: [{id: 'private-reference', name: '<New>', earlier: null, recent: overall}]},
    sessions: [{
      id: 'session/example', title: 'A <draft>', project_name: 'Example project', last_active: '2026-01-01T10:00:00Z',
      elapsed_ms: 250, timed_ms: 200, wait_ms: null, unmeasured_ms: 50, tools: 1, failures: 0, retries: null, usage: missing,
      partial: noGaps,
    }],
    summary: {
      usage, timed_ms: 1200, wait_ms: 1000, paired: { count: 1, timed_ms: 1000, wait_ms: 1000 },
      partial: noGaps,
      coverage: { timed: 2, waiting: 1, total: 1, input: 1, output: 1, cached: 1, reasoning: 1 },
    },
    actions: [
      { lane: 'command', count: 2, timed: 2, duration_ms: 1000 },
      { lane: 'agent_wait', count: 1, timed: 1, duration_ms: 1000 },
      { lane: 'messages', count: 1, timed: 0, duration_ms: null },
    ],
    trend: {
      start_day: '2025-12-29', end_day: '2026-01-04',
      projects: [
        { id: null, name: 'Unassigned', days: [{ day: '2026-01-01', usage: { ...missing, total: 0 } }] },
        { id: 'private-reference', name: '<New>', days: [{ day: '2025-12-31', usage }] },
      ],
    },
  };
}

describe('Stats overview projections', () => {
  it('keeps the task scope on timeline links and distinguishes malformed filters from absent ones', () => {
    const url = new URL(timelinePath('session', 90, 'task:1'), 'https://pcp.test');
    expect(timelineTask(url.searchParams)).toBe('task:1');
    expect(timelineDays(url.searchParams)).toBe(90);
    expect(timelineTask(new URLSearchParams())).toBeUndefined();
    for (const id of ['', '.', '..', 'a/b', 'a%26b', 'a&stats_task=b', 'a&stats_task=a', 'x'.repeat(161)]) {
      expect(timelineTask(new URLSearchParams('stats_task=' + id))).toBeNull();
    }
  });

  it('keeps the selected context window and rejects ambiguous or unsupported timeline values', () => {
    for (const days of [7, 30, 90]) {
      const path = timelinePath('session&stats_days=15', days);
      const query = new URL(path, 'https://pcp.test').searchParams;
      expect(query.get('session')).toBe('session&stats_days=15');
      expect(timelineDays(query)).toBe(days);
      expect(query.getAll('stats_days')).toEqual(days === 30 ? [] : [String(days)]);
    }
    expect(timelineDays(new URLSearchParams('stats_days=30'))).toBe(30);
    for (const value of ['', '07', '7.0', '90days', '1e1', '365', '-7', '7&stats_days=90', '90&stats_days=90']) {
      expect(timelineDays(new URLSearchParams('stats_days=' + value))).toBe(30);
    }
    expect(timelinePath('session', 365)).toBe('/dashboard?session=session&stats=1');
  });

  it('uses only complete event counts and all three explicit decimal rates for a what-if estimate', () => {
    const metrics = sample().efficiency.overall;
    const rates = {fresh: '2', cached: '.5', output: '10'};
    // 15 fresh, 60 cached, 25 output. Extra incomplete events are unpriced.
    metrics.usage_events = 4;
    metrics.output.tokens = 3000;
    metrics.cache.input = 2000;
    expect(estimateCost(metrics, rates)).toBeCloseTo(310 / 1_000_000, 12);
    expect(estimateCost(metrics, {fresh: '0', cached: '0.0', output: '0'})).toBe(0);
    for (const bad of ['', ' ', '-1', '1e3', '1,2', '1.', '1.2.3', 'NaN', 'Infinity', '9'.repeat(400)]) {
      for (const key of ['fresh', 'cached', 'output']) {
        expect(estimateCost(metrics, {...rates, [key]: bad})).toBeNull();
      }
    }
    metrics.complete = {count: 1, fresh: 0, cached: 0, output: 0};
    expect(estimateCost(metrics, rates)).toBe(0);
    expect(estimateCost(metrics, {...rates, cached: ''})).toBeNull();
    for (const invalid of [null, -1, Number.MAX_SAFE_INTEGER + 1]) {
      metrics.complete.fresh = invalid;
      expect(estimateCost(metrics, rates)).toBeNull();
    }
    metrics.complete = {count: 0, fresh: null, cached: null, output: null};
    expect(estimateCost(metrics, rates)).toBeNull();
  });

  it('distinguishes zero numerators, missing denominators and partial coverage', () => {
    const metrics = sample().efficiency.overall;
    const get = (label: string) => figures(metrics).find(item => item.label === label)!;
    expect(get('Cache share').value).toBe('80%');
    expect(get('Fresh input').value).toBe('15');
    expect(get('Wait share').value).toBe('100%');
    expect(get('Compactions').value).toBe('Unmeasured');
    expect(get('Failures').value).toBe('0');
    metrics.waiting.wait_ms = 0;
    metrics.cache.cached = 0;
    expect(get('Cache share').value).toBe('0%');
    expect(get('Wait share').value).toBe('0%');
    metrics.waiting.timed_ms = 0;
    metrics.cache.input = 0;
    expect(get('Cache share').value).toBe('Unmeasured');
    expect(get('Fresh input').value).toBe('0');
    expect(get('Wait share').value).toBe('Unmeasured');
  });

  it('uses the displayed spans as denominator and renders single, missing, zero and very small shares honestly', () => {
    const result = sectors([1000, 1000, null, 0]);
    expect(result.total).toBe(2000);
    expect(share(1000, result.total)).toBe('50%');
    expect(result.paths.slice(-2)).toEqual([null, null]);
    expect(result.paths[0]).not.toEqual(result.paths[1]);
    expect(sectors([null, 0]).total).toBe(0);
    expect(sectors([null, null]).total).toBeNull();
    expect(sectors([5]).paths[0]?.match(/A91/g)).toHaveLength(2);
    expect(share(0, 50)).toBe('0%');
    expect(share(null, 50)).toBeNull();
    expect(share(1, 5000)).toBe('<0.1%');
    expect(share(4999, 5000)).toBe('>99.9%');
    expect(share(0, 0)).toBeNull();
  });

  it('keeps UTC dates aligned across year boundaries and never draws a line across a missing day', () => {
    const { trend, days } = sample();
    const dates = utcDays(trend, days);
    expect(dates).toEqual(['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
    const lines = projectLines(trend, dates, 'total');
    expect(lines.map(line => line.name)).toEqual(['<New>', 'Unassigned']);
    expect(lines[0].values).toEqual([null, null, 100, null, null, null, null]);
    expect(lines[1].values[3]).toBe(0);
    expect(lines[1].total).toBe(0);
    expect(projectLines(trend, dates, 'cached').map(line => line.total)).toEqual([60, null]);
    expect(sumMeasured([null])).toBeNull();
    expect(linePath([null, 1, 0, null, 3], i => i * 20, v => 100 - v)).toBe('M20 99L40 100M80 97');
    for (const max of [0, 1, 4, 576, 10000, 1000000000]) {
      expect(axisStep(max)).toBeGreaterThan(0);
      expect(axisStep(max) * 4).toBeGreaterThanOrEqual(max);
    }
  });

  it('keeps project labels distinct across measures without exposing project identifiers', () => {
    const { trend, days } = sample();
    const dates = utcDays(trend, days);
    const row = trend.projects[1];
    trend.projects.push({ ...row, id: 'private-other', days: [] },
      { ...row, id: 'private-third', name: '<New> (project 1)' },
      { ...row, id: 'private-fourth', name: 'Unassigned' });
    const labels = (measure: 'total' | 'input') =>
      new Map(projectLines(trend, dates, measure).map(line => [line.id, line.name]));
    const initial = labels('total');
    expect(new Set(initial.values()).size).toBe(trend.projects.length);
    expect(initial.get(null)).toBe('Unassigned');
    expect([...initial.values()].join()).not.toContain('private');
    trend.projects.reverse();
    const next = labels('input');
    for (const [id, name] of initial) expect(next.get(id)).toBe(name);
  });

  it('sends sort and pagination to the server and accepts an enforced last page after a session disappears', () => {
    expect(overviewPath(7, firstPage)).toBe('/api/v1/stats?days=7');
    expect(overviewPath(90, { sort: 'tokens', order: 'asc', page: 3, limit: 25 }))
      .toBe('/api/v1/stats?days=90&page=3&limit=25&sort=tokens&order=asc');
    const data = sample();
    const query = { ...firstPage, page: 3 };
    expect(() => checkOverview(data, 7, query)).not.toThrow();
    expect(() => checkOverview({ ...data, page: 1 }, 7, query)).toThrow();
    expect(() => checkOverview(data, 30, query)).toThrow();
    expect(() => checkOverview({...data, total: 12}, 7, query)).toThrow();
    expect(() => checkOverview(data, 7, { ...query, sort: 'timed' })).toThrow();
    data.trend.projects[0].days[0].day = '2025-11-30';
    expect(() => checkOverview(data, 7, query)).toThrow();
  });
});

describe('Stats overview markup', () => {
  beforeAll(() => { vi.stubGlobal('React', React); });
  afterAll(() => { vi.unstubAllGlobals(); });
  const render = (data: StatsOverview) =>
    renderToStaticMarkup(React.createElement(Overview, { data, pending: false, change: vi.fn() }));

  it('shows percentiles, sample sizes, sparse warnings and empty rates without offering estimates for incomplete counts', () => {
    const data = sample();
    const html = render(data);
    expect(html).toContain('Time to first token');
    expect(html).toContain('400 ms');
    expect(html).toContain('760 ms at p95');
    expect(html).toContain('2 of 3 records timed and complete');
    expect(html).toContain('Sparse');
    expect(html).toContain('50 ms');
    expect(html).toContain('Compare similar work');
    expect(html).toContain('both halves');
    expect(html).toContain('What-if calculator');
    expect(html).toContain('Enter all three rates');
    expect(html).not.toContain('Estimate ·');
    data.efficiency.overall.complete = {count: 0, fresh: null, cached: null, output: null};
    const missing = render(data);
    expect(missing).toContain('No estimate is available');
    expect(missing).not.toContain('Uncached input rate');
  });

  it('presents full-window totals, pie controls and links while displaying a later table page', () => {
    const html = render(sample());
    expect(html).toContain('11–11 of 11 sessions');
    expect(html).toContain('1 of 11 sessions');
    expect(html).toContain('Commands · 1 s · 50%');
    expect(html).toContain('Input · 75 · 75%');
    expect(html.match(/data-slice=/g)).toHaveLength(4);
    expect(html).toContain('Cached input · 60');
    expect(html).not.toContain('Partial token coverage');
    expect(html).toContain('aria-label="Inspect token day"');
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain('href="/dashboard?session=session%2Fexample&amp;stats=1&amp;stats_days=7"');
    expect(html).toContain('A &lt;draft&gt;');
    expect(html).toContain('&lt;New&gt;');
    expect(html).not.toContain('private-reference');
  });

  it('explains missing paired counters even when input plus output equals the recorded total', () => {
    const data = sample();
    data.trend.projects = [];
    data.summary.usage = { input: 10, output: 10, cached: 95, reasoning: 60, total: 20 };
    data.summary.partial = { ...noGaps, missing_total: 2, cached_without_input: 1, reasoning_without_output: 1 };
    data.sessions[0].usage = data.summary.usage;
    data.sessions[0].partial = data.summary.partial;
    const html = render(data);
    expect(html).toContain('Input · 10 · 50%');
    expect(html).toContain('Cached input · 95');
    expect(html).toContain('Partial token coverage');
    expect(html).toContain('1 event with cached tokens and no input count');
    expect(html).toContain('1 event with reasoning tokens and no output count');
    expect(html).toContain('2 events without a reported or calculable total');
    expect(html).toContain('1 of 11 sessions · Partial');
    expect(html).toMatch(/data-metric="tokens"[^]*?>20<[^]*?>Partial</);
  });

  it('keeps unmeasured days, token categories and actions distinct from an empty session window', () => {
    const data = sample();
    data.trend.projects = [];
    data.actions = [];
    data.summary.usage = missing;
    const html = render(data);
    expect(html).toContain('No dated measurements');
    expect(html).toContain('No actions recorded.');
    expect(html).toContain('Unmeasured');
    expect(html).not.toContain('additional tokens');
    expect(html).not.toContain('data-slice=');
    const empty = render({ ...data, page: 1, sessions: [], total: 0 });
    expect(empty).toContain('No recent personal sessions');
    expect(empty).not.toContain('View timeline');
  });

  it('explains the measured difference between plotted tokens and the active session totals', () => {
    const data = sample();
    data.summary.usage = {...usage, total: 125};
    const html = render(data);
    expect(html).toContain('100</strong> tokens plotted');
    expect(html).toContain('25 additional tokens are in the session totals');
    data.trend.projects = [];
    expect(render(data)).toContain('125 additional tokens are in the session totals');
  });
});
