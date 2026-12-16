import { inRange, type ActivityEvent, type Range, type TimedEvent } from '@/lib/stats/activity.mjs';

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max,n));
export const ratio = (time: number, [start,end]: Range) => end === start ? .5 : clamp((time-start)/(end-start),0,1);
export const sameRange = (a: Range | null, b: Range | null) => a?.[0] === b?.[0] && a?.[1] === b?.[1];

export function zoomAt(domain: Range, window: Range, fraction: number, scale: number, pan = 0): Range {
  const [min,max] = domain;
  if (min === max) return domain;
  const old = window[1]-window[0];
  const size = clamp(Math.round(old*scale),1,max-min);
  const start = clamp(Math.round(window[0] + (old-size)*clamp(fraction,0,1) + pan),min,max-size);
  return [start,start+size];
}

export function clipDuration(event: ActivityEvent, range?: Range | null) {
  const {startMs, endMs, durationMs} = event;
  if (!range || durationMs === null || startMs === null || endMs === null) return durationMs;
  return Math.max(0,Math.min(range[1],endMs)-Math.max(range[0],startMs));
}

export function intervalLabel(ms: number, exact = true) {
  const value = Math.max(0,Math.round(ms));
  const pad = (v: number) => String(v).padStart(2,'0');
  const h = Math.floor(value/3600000);
  const m = Math.floor(value/60000)%60;
  const s = Math.floor(value/1000)%60;
  return (h ? h+':'+pad(m) : String(m))+':'+pad(s)+(exact ? '.'+String(value%1000).padStart(3,'0') : '');
}

export function snapTime(time: number, edges: number[], threshold: number) {
  let lo = 0, hi = edges.length;
  while (lo < hi) {
    const mid = Math.floor((lo+hi)/2);
    if (edges[mid] < time) lo = mid+1; else hi = mid;
  }
  const before = edges[lo-1] ?? -Infinity, after = edges[lo] ?? Infinity;
  const target = time-before <= after-time ? before : after;
  return Math.abs(target-time) <= threshold ? target : Math.round(time);
}

export function intervalEvents(events: TimedEvent[], range: Range) {
  const matches = events.filter(e => inRange(e,range));
  // Turn envelopes and generated gaps provide context but do not crowd out
  // individual actions. If only a gap is selected, explain it explicitly.
  const actions = matches.filter(e => e.lane !== 'turns' && e.lane !== 'unmeasured');
  if (actions.length) return actions;
  const gaps = matches.filter(e => e.lane === 'unmeasured');
  return gaps.length ? gaps : matches;
}

export type Mark = {
  items: TimedEvent[];
  left: number;
  right: number;
  from: number;
  to: number;
  level: number;
};

// Keep exact time on the painted mark and expand only the interaction area.
// At most two levels per category. Dense or coincident events share a hit
// target and open a chronological list. A long call stays on its own level.
export function packEvents(events: TimedEvent[], view: Range, width: number, target: number) {
  const marks: Mark[] = [], tails: Mark[] = [];
  if (width < 1) return marks;
  for (const event of events) {
    if (!inRange(event,view)) continue;
    const from = ratio(event.startMs,view)*width;
    const to = ratio(event.endMs,view)*width;
    const hit = Math.min(width,Math.max(target,to-from));
    const left = clamp((from+to-hit)/2,0,width-hit);
    const right = left+hit;
    let level = tails.findIndex(item => item.right <= left);
    if (level < 0 && tails.length < 2) level = tails.length;
    if (level === -1) {
      const last = tails[1].from >= tails[0].from ? tails[1] : tails[0];
      last.items.push(event);
      last.right = Math.max(last.right,right);
      last.to = Math.max(last.to,to);
    } else {
      const mark = {items:[event],from,to,left,right,level};
      marks.push(mark);
      tails[level] = mark;
    }
  }
  return marks;
}
