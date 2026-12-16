import { describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/lib/stats/timeline.mjs';
import { clock, describeRows, duration, position } from '../src/components/dashboard/stats-display';

const start = Date.UTC(2026, 5, 14);
const message = { id: 'private-anchor', ordinal: 47, role: 'user' };

describe('Session stats display', () => {
  it('distinguishes repeated operations at a single message without exposing event or message IDs', () => {
    const base = { message_id: message.id, state: 'complete' as const, round_key: 'a'.repeat(64) };
    const timeline = buildTimeline([message], [
      { ...base, key: base.round_key, kind: 'round', sequence: 0, start_ms: start, end_ms: start + 100 },
      { ...base, key: 'b'.repeat(64), kind: 'tool', tool: 'read_file', sequence: 3, start_ms: start + 50, end_ms: start + 90 },
      { ...base, key: 'c'.repeat(64), kind: 'model', sequence: 2, start_ms: start + 25, usage: { total: 0 } },
      { ...base, key: 'd'.repeat(64), kind: 'tool', tool: 'read_file', sequence: 1, start_ms: start + 10, end_ms: start + 60 },
    ]);
    const entries = describeRows(timeline.rows);
    const tools = entries.filter(({ row }) => row.kind === 'tool');
    expect(tools.map(item => item.detail)).toEqual([
      'Turn 1 · Operation 1 · read_file · Message #47',
      'Turn 1 · Operation 3 · read_file · Message #47',
    ]);
    expect(tools.map(({ row }) => position(row, timeline))).toEqual([
      { left: 10, width: 50 }, { left: 50, width: 40 },
    ]);
    const request = entries.find(({ row }) => row.kind === 'model')!;
    expect(position(request.row, timeline)).toEqual({ left: 25, width: 0 });
    expect(request.row.usage.total).toBe(0);
    expect(tools[0].row.usage.total).toBeNull();
    for (const { label, detail, row } of entries) {
      expect(label + detail).not.toContain(message.id);
      expect(label + detail).not.toContain(row.key);
    }
  });

  it('centers a lone timestamp and distinguishes unmeasured times from a real zero', () => {
    const timeline = buildTimeline([{ ...message, observedAt: new Date(start).toISOString() }]);
    const row = timeline.rows.find(item => item.kind === 'message')!;
    expect(position(row, timeline)).toEqual({ left: 50, width: 0 });
    expect(duration(row.durationMs)).toBe('Unmeasured');
    expect(duration(0)).toBe('0 ms');
    expect(clock(row.endMs)).toBe('Unmeasured');
    expect(timeline.usage.total).toBeNull();
    const unknown = buildTimeline([message]);
    expect(position(unknown.rows[0], unknown)).toBeNull();
  });
});
