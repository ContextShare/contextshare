import type { Timeline, TimelineRow } from '@/lib/stats/timeline.mjs';
import { laneInfo } from './activity-labels';

export type Entry = { row: TimelineRow; label: string; detail: string };
export type Spotlight = { entry: Entry; fromMessage: boolean };
export const kinds = { round: 'Turn', message: 'Message', model: 'Model request', tool: 'Tool' };
export const sources = { provider: 'Provider', recorded: 'Recorded', observed: 'Observed', unavailable: 'Unmeasured' };

// The ordinal identifies a transcript message. Within a turn the operation
// number distinguishes repeated calls to the same tool at that anchor.
export function describeRows(rows: TimelineRow[]): Entry[] {
  const numbers = new Map<number, number>();
  return rows.map(row => {
    const turn = 'Turn ' + row.round;
    const anchor = 'Message #' + row.ordinal;
    if (row.kind === 'round') return { row, label: turn, detail: turn + ' · ' + anchor };
    if (row.kind === 'message') {
      return { row, label: row.role + ' #' + row.ordinal, detail: turn + ' · ' + anchor + ' · ' + row.role };
    }
    const number = (numbers.get(row.round) ?? 0) + 1;
    numbers.set(row.round, number);
    const name = row.action ? laneInfo[row.action].label+(row.tool?' · '+row.tool:'') : row.tool || kinds[row.kind];
    return { row, label: name + ' · ' + number, detail: `${turn} · Operation ${number} · ${name} · ${anchor}` };
  });
}

export function duration(ms: number | null) {
  if (ms === null) return 'Unmeasured';
  if (ms < 1000) return ms + ' ms';
  if (ms < 60000) return ms / 1000 + ' s';
  if (ms < 3600000) return Math.floor(ms / 60000) + 'm ' + Math.floor(ms % 60000 / 1000) + 's';
  return Math.floor(ms / 3600000) + 'h ' + Math.floor(ms % 3600000 / 60000) + 'm';
}

export function clock(ms: number | null, date = false) {
  if (ms === null) return 'Unmeasured';
  const time = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return (date ? time.toLocaleDateString() + ' ' : '') +
    [time.getHours(), time.getMinutes(), time.getSeconds()].map(pad).join(':') + '.' +
    String(time.getMilliseconds()).padStart(3, '0');
}

export function position(row: TimelineRow, timeline: Timeline) {
  const origin = timeline.startMs;
  const limit = timeline.endMs;
  const point = row.startMs ?? row.endMs;
  if (origin === null || limit === null || point === null) return null;
  const percent = (ms: number) => limit === origin ? 50 : Math.max(0, Math.min(100, 100 * (ms - origin) / (limit - origin)));
  const left = percent(point);
  const right = percent(row.endMs ?? point);
  return { left, width: Math.max(0, right - left) };
}
