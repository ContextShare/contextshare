import { describe, expect, it } from 'vitest';
import { dueAtFromInput, dueDateInput } from '../src/components/tasks/due-date';
import { updateTaskSchema } from '../src/lib/task-validations';

describe('UTC task due dates', () => {
  it.each(['2028-02-29', '2026-03-08', '2026-11-01', '2026-12-31'])(
    'uses the final UTC second of %s for a new or changed deadline', day => {
      const due = dueAtFromInput(day, null);
      expect(due).toBe(day + 'T23:59:59.000Z');
      expect(dueAtFromInput(day, '2025-12-31T12:34:00Z')).toBe(due);
      expect(dueDateInput(due)).toBe(day);
      expect(updateTaskSchema.safeParse({ due_at: due }).success).toBe(true);
    },
  );

  it.each([
    ['2026-04-02T00:00:00.000Z', '2026-04-02'],
    ['2026-04-02T12:34:56.789Z', '2026-04-02'],
    ['2026-04-02T23:59:59.000Z', '2026-04-02'],
    ['2026-04-02T01:00:00+08:00', '2026-04-01'],
    ['2026-04-02T23:00:00-07:00', '2026-04-03'],
  ])('preserves the stored deadline %s when the day is unchanged', (saved, day) => {
    expect(dueDateInput(saved)).toBe(day);
    expect(dueAtFromInput(day, saved)).toBe(saved);
  });

  it('clears an existing deadline and renders an unset date as an empty input', () => {
    expect(dueAtFromInput('', '2026-04-02T00:00:00Z')).toBeNull();
    expect(dueAtFromInput('', null)).toBeNull();
    expect(dueDateInput(null)).toBe('');
    expect(dueDateInput('invalid')).toBe('');
  });
});
