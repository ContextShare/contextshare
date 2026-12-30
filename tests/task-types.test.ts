import { describe, it, expect } from 'vitest';
import { sortTasks, progressLabel } from '../src/lib/task-types';
import { taskFixture as task } from './task-fixture';

describe('sortTasks', () => {
  it('orders first activity oldest first with creation and position fallbacks', () => {
    const list = [
      task({ id: 'a', position: 2 }),
      task({ id: 'b', position: 1 }),
      task({ id: 'import', first_activity_at: '2025-08-12T00:00:00Z' }),
    ];
    expect(sortTasks(list, 'started').map(t => t.id)).toEqual(['import','b','a']);
    expect(sortTasks(list, 'started','desc').map(t => t.id)).toEqual(['a','b','import']);
  });

  it.each([
    {
      name: 'sorts by name ascending by default', key: 'name',
      items: [{ id: 'b' }, { id: 'a' }, { id: 'c' }], expected: ['a', 'b', 'c'],
    },
    {
      name: 'sorts times newest first by default', key: 'updated',
      items: [{ id: 'old', updated_at: '2026-01-01T00:00:00Z' }, { id: 'new', updated_at: '2026-02-01T00:00:00Z' }],
      expected: ['new', 'old'],
    },
    {
      name: 'sinks unassigned categories to the end ascending', key: 'category',
      items: [{ id: 'unassigned', topic_title: null }, { id: 'assigned', topic_title: 'alpha' }],
      expected: ['assigned', 'unassigned'],
    },
    {
      name: 'sinks null progress to the end ascending', key: 'progress',
      items: [{ id: 'progress-null', expected_turns: 5, progress: null }, { id: 'progress-1', expected_turns: 2, progress: 0.5 }],
      expected: ['progress-1', 'progress-null'],
    },
    {
      name: 'sinks unset priority (null) to the end ascending', key: 'priority',
      items: [{ id: 'unset', priority: null }, { id: 'p0', priority: 0 }, { id: 'p3', priority: 3 }],
      expected: ['p0', 'p3', 'unset'],
    },
  ] as const)('$name', ({ key, items, expected }) => {
    expect(sortTasks(items.map(task), key).map(t => t.id)).toEqual(expected);
  });

  it('honors an explicit reverse direction', () => {
    const list = [task({ id: 'a' }), task({ id: 'b' })];
    expect(sortTasks(list, 'name', 'desc').map((t) => t.id)).toEqual(['b', 'a']);
  });
});

describe('progressLabel', () => {
  it('returns an empty string without a target', () => {
    expect(progressLabel({ expected_turns: null, progress: null })).toBe('');
  });
  it('returns a rounded percentage', () => {
    expect(progressLabel({ expected_turns: 4, progress: 0.75 })).toBe('75%');
  });
});
