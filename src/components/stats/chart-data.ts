import type { StatsOverview } from '@/lib/stats-overview';
import type { Usage } from '@/lib/stats/timeline.mjs';

export type TokenMeasure = keyof Usage;
export const measures = {
  total: 'Total tokens', input: 'Input', output: 'Output', cached: 'Cached input', reasoning: 'Reasoning output',
} satisfies Record<TokenMeasure, string>;

export function sumMeasured(values: (number | null)[]) {
  const known = values.filter((v): v is number => v != null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}

export function share(value: number | null, total: number | null) {
  if (value === null || !total) return null;
  if (value > 0 && value < total / 1000) return '<0.1%';
  if (value < total && value > total * 0.999) return '>99.9%';
  return (value / total).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 });
}

// A share is always relative to the displayed, measured categories. In
// particular, action durations may overlap across different categories.
export function sectors(values: (number | null)[]) {
  const total = sumMeasured(values);
  function position(part: number) {
    const angle = Math.PI * (part * 2 - 0.5);
    return [100 + Math.cos(angle) * 91, 100 + Math.sin(angle) * 91].join(' ');
  }
  let offset = 0;
  const paths = values.map(value => {
    if (!value || !total) return null;
    if (value === total) return 'M100 9 A91 91 0 1 1 100 191 A91 91 0 1 1 100 9 Z';
    const start = position(offset / total);
    offset += value;
    return 'M100 100 L' + start + ' A91 91 0 ' + (value > total / 2 ? 1 : 0) + ' 1 ' + position(offset / total) + ' Z';
  });
  return { total, paths };
}

export function utcDays(trend: StatsOverview['trend'], days: number) {
  const start = Date.parse(trend.start_day + 'T00:00:00Z');
  const end = Date.parse(trend.end_day + 'T00:00:00Z');
  if (end - start !== (days - 1) * 86400000) throw new Error('Invalid UTC day range');
  return Array.from({ length: days }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
}

export function projectLabels(projects: {id: string | null; name: string}[]) {
  // Display names are not unique. Number collisions before sorting by
  // usage, keeping the labels stable as the measure changes. The null
  // project always retains its distinct Unassigned label.
  const groups = new Map<string, string[]>();
  for (const { id, name } of projects) {
    if (id === null) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(id);
  }
  const labels = new Map<string, string>();
  for (const [name, ids] of groups) {
    if (ids.length === 1 && name !== 'Unassigned') continue;
    let n = 0;
    for (const id of ids.sort()) {
      let label: string;
      do { label = name + ' (project ' + ++n + ')'; } while (groups.has(label));
      labels.set(id, label);
    }
  }
  return (project: {id: string | null; name: string}) =>
    project.id === null ? 'Unassigned' : labels.get(project.id) ?? project.name;
}

export function projectLines(trend: StatsOverview['trend'], dates: string[], measure: TokenMeasure) {
  const label = projectLabels(trend.projects);
  return trend.projects.map(project => {
    const byDate = new Map(project.days.map(row => [row.day, row.usage[measure]]));
    const values = dates.map(day => byDate.get(day) ?? null);
    const total = sumMeasured(values);
    const name = label(project);
    return { id: project.id, name, values, total };
  }).sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.name.localeCompare(b.name));
}

// Start a new polyline on the next reported day. Missing is neither a
// recorded zero nor evidence that token use continued through the gap.
export function linePath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number) {
  return values.map((value, i) => value === null ? '' :
    (values[i - 1] == null ? 'M' : 'L') + x(i) + ' ' + y(value)).join('');
}

export function axisStep(max: number) {
  const base = 10 ** Math.floor(Math.log10(Math.max(1, max / 4)));
  return [base, 2 * base, 5 * base, 10 * base].find(step => step * 4 >= max) ?? base;
}
