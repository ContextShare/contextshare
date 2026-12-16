import type { Action, Timeline, TimelineRow } from './timeline.mjs';

export type Lane = Action | 'turns' | 'messages' | 'model' | 'read' | 'edit' | 'search' | 'command' |
  'command_io' | 'web' | 'browser' | 'mcp' | 'agent' | 'decision' | 'approval' |
  'planning' | 'image' | 'other' | 'unmeasured';
export type Range = readonly [number, number];
export type DecisionWait = {start_ms:number; end_ms:number};
export type ActivityEvent = {
  key: string;
  lane: Lane;
  row: TimelineRow | null;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
};
export type TimedEvent = ActivityEvent & {startMs:number; endMs:number};
export type Activity = {
  events: TimedEvent[];
  unplaced: ActivityEvent[];
  lanes: {id: Lane; events: TimedEvent[]}[];
  range: Range | null;
  elapsedMs: number | null;
  timedMs: number | null;
  unmeasuredMs: number | null;
};

export function buildActivity(timeline: Timeline, options?: {
  round?: number | null; decisionWaits?: readonly DecisionWait[];
}): Activity;
export function inRange(event: ActivityEvent, range: Range): boolean;
export function coverageMs(events: readonly ActivityEvent[], range?: Range): number | null;
