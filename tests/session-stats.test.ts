import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mergeStatsEvent, statsEvent, statsUpload, type StatsEvent } from '../src/lib/session-stats/contract';
import { publicEvent, recordedEvent, statsRow } from '../src/lib/session-stats/rows';

const key = 'a'.repeat(64);
const event: StatsEvent = {
  key, kind: 'message', state: 'running', sequence: 0, message_key: 'c'.repeat(64) + ':1', start_ms: 1_700_000_000_000,
};
const batch = {native_id: randomUUID(), run_id: randomUUID(), fingerprint: key, events: [event]};

describe('private session statistics contract', () => {
  it('accepts all event kinds with exact counts, explicit zeroes and partial timing', () => {
    const events = [
      {...event, usage: {input: 3, output: 0, cached: 3, reasoning: 0, total: 3}},
      {...event, key: 'b'.repeat(64), kind: 'model', usage: {total: 0}},
      {...event, key: 'c'.repeat(64), kind: 'round', round_key: 'c'.repeat(64)},
      {...event, key: 'd'.repeat(64), kind: 'tool', tool: 'other', duration_ms: 2_678_400_000},
    ];
    expect(statsUpload.parse({...batch, events}).events).toEqual(events);
    for (const item of events) {
      const row = statsRow('session', 'anchor', statsEvent.parse(item));
      expect(recordedEvent(row)).toEqual(item);
      const {message_key, ...rest} = item;
      expect(publicEvent(row)).toEqual({...rest, message_id: 'anchor'});
      expect(JSON.stringify(publicEvent(row))).not.toContain(message_key);
    }
  });

  it('rejects caller-selected sessions, unbounded reports and ambiguous keys', () => {
    for (const override of [
      {session_id: 'forbidden'}, {native_id: 'not-native'}, {run_id: 'bad'}, {fingerprint: key.toUpperCase()},
      {events: []}, {events: [event, event]},
      {events: Array.from({length: 201}, (_, i) => ({...event, key: i.toString(16).padStart(64, '0')}))},
    ]) expect(statsUpload.safeParse({...batch, ...override}).success).toBe(false);
  });

  it('round-trips only compatible timing actions and explicit model intervals', () => {
    const end_ms = event.start_ms! + 20;
    const interval = {...event, state: 'complete', end_ms};
    const model = {...interval, kind: 'model'};
    for (const [tool, action] of [
      ['agent', 'agent_wait'], ['approval', 'user_wait'], ['write_stdin', 'command_poll'], ['other', 'sleep'],
    ]) {
      const timed = {...interval, kind: 'tool', tool, action};
      expect(recordedEvent(statsRow('s', 'm', statsEvent.parse(timed)))).toEqual(timed);
      expect(statsEvent.safeParse({...timed, tool: 'mcp'}).success).toBe(false);
      expect(statsEvent.safeParse({...model, action}).success).toBe(false);
    }
    for (const action of ['model_wait', 'turn_ttft', 'api_retry', 'streaming', 'queue', 'compaction', 'idle']) {
      const timed = {...model, action};
      expect(recordedEvent(statsRow('s', 'm', statsEvent.parse(timed)))).toEqual(timed);
      expect(statsEvent.safeParse({...timed, start_ms: undefined, duration_ms: 20}).success).toBe(true);
      expect(statsEvent.safeParse({...timed, end_ms: undefined, duration_ms: 20}).success).toBe(true);
      expect(statsEvent.safeParse({...timed, start_ms: undefined}).success).toBe(action === 'compaction');
      for (const override of [
        {usage: {input: 0}}, {end_ms: undefined}, {duration_ms: 1}, {kind: 'message'}, {kind: 'round'},
        {kind: 'tool', tool: 'other'}, {start_ms: undefined, end_ms: undefined, duration_ms: 20},
      ]) expect(statsEvent.safeParse({...timed, ...override}).success).toBe(false);
    }
    const sleep = {...interval, kind: 'tool', tool: 'other', action: 'sleep'};
    for (const override of [{end_ms: undefined}, {start_ms: undefined}, {state: 'running'}, {state: 'cancelled'}]) {
      expect(statsEvent.safeParse({...sleep, ...override}).success).toBe(false);
    }
    expect(statsEvent.safeParse({...model, action: 'private-command'}).success).toBe(false);
    expect(statsEvent.safeParse({...model, action: 'compaction', start_ms: undefined, state: 'running'}).success).toBe(false);
  });

  it('preserves timing detail across upgrades and legacy replays without reclassifying known events', () => {
    const old: StatsEvent = {...event, kind: 'tool', tool: 'other'};
    for (const [tool, action] of [['agent', 'agent_wait'], ['approval', 'user_wait']] as const) {
      const timed: StatsEvent = {...old, tool, action};
      expect(mergeStatsEvent(old, timed)).toEqual(timed);
      expect(mergeStatsEvent(timed, old)).toEqual(timed);
      expect(mergeStatsEvent(timed, {...timed, action: undefined})).toEqual(timed);
      expect(mergeStatsEvent({...old, tool: 'mcp'}, timed)).toBeNull();
      expect(mergeStatsEvent(old, {...old, tool})).toBeNull();
      expect(mergeStatsEvent(old, {...timed, key: 'e'.repeat(64)})).toBeNull();
    }
    expect(mergeStatsEvent(old, {...old, tool: 'write_stdin', action: 'command_poll'})).toBeNull();
    const timed: StatsEvent = {...event, kind: 'model', action: 'turn_ttft', duration_ms: 0};
    expect(mergeStatsEvent(timed, {...timed, action: 'model_wait'})).toBeNull();
    expect(mergeStatsEvent(timed, {...timed, action: undefined, usage: {input: 1}})).toBeNull();
    expect(mergeStatsEvent({...timed, action: undefined, usage: {input: 1}}, timed)).toBeNull();
  });

  it('keeps arbitrary strings, tools, raw IDs, unexpected fields and invalid ranges out', () => {
    for (const override of [
      {key: key.toUpperCase()}, {key: key.slice(1)}, {kind: 'action'}, {state: 'success'},
      {message_key: undefined}, {message_key: key}, {message_key: key + ':x'},
      {message_key: key + ':' + '1'.repeat(136)}, {message_id: 'raw'}, {content: 'prompt'},
      {provider: 'private provider'}, {detail: {args: 'private'}}, {tool: 'exec_command'},
      {kind: 'tool'}, {kind: 'tool', tool: 'mcp_private_server'}, {kind: 'tool', tool: 'mcp', args: []},
      {kind: 'tool', tool: 'other', usage: {input: 1}}, {kind: 'round', usage: {total: 0}},
      {kind: 'round', round_key: 'b'.repeat(64)}, {round_key: null},
      {sequence: -1}, {sequence: 1.1}, {sequence: 2_147_483_648},
      {start_ms: 946_684_799_999}, {end_ms: 4_102_444_800_001}, {end_ms: 1_600_000_000_000},
      {duration_ms: -1}, {duration_ms: 2_678_400_001}, {duration_ms: 10, end_ms: event.start_ms},
    ]) expect(statsEvent.safeParse({...event, ...override}).success).toBe(false);
    for (const usage of [
      {}, null, {input: null}, {input: 1, text: 'private'}, {cost: 1}, {input: -1}, {output: 1.5},
      {total: 2_147_483_648}, {input: 2, cached: 3}, {reasoning: 1, output: 0},
      {total: 10, input: 5, output: 6}, {total: 1, cached: 2},
    ]) expect(statsEvent.safeParse({...event, usage}).success).toBe(false);
  });

  it('monotonically completes events, preserves older replays and rejects conflicting revisions', () => {
    const partial = {...event, usage: {input: 10}};
    const done: StatsEvent = {...event, state: 'complete', end_ms: event.start_ms! + 50, usage: {output: 0, total: 10}};
    const merged = mergeStatsEvent(partial, done)!;
    expect(merged).toEqual({...done, usage: {input: 10, output: 0, total: 10}});
    expect(mergeStatsEvent(merged, partial)).toEqual(merged);
    expect(mergeStatsEvent(merged, {...event, state: 'unknown'})).toEqual(merged);
    expect(mergeStatsEvent({...event, state: 'unknown'}, event)).toEqual(event);
    for (const state of ['failed', 'cancelled'] as const) {
      expect(mergeStatsEvent(partial, {...event, state})).toMatchObject({state});
      expect(mergeStatsEvent(merged, {...event, state})).toBeNull();
    }
    for (const change of [
      {key: 'b'.repeat(64)}, {message_key: key + ':2'}, {sequence: 1}, {usage: {input: 11}},
      {usage: {total: 3}}, {usage: {cached: 11}}, {duration_ms: 51}, {start_ms: event.start_ms! + 1},
    ]) expect(mergeStatsEvent(merged, {...event, ...change})).toBeNull();
  });
});
