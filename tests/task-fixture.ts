import type { TaskItem } from '../src/lib/task-types';

export function taskFixture(overrides: Partial<TaskItem> & Pick<TaskItem, 'id'>): TaskItem {
  return {
    parent_id: null,
    topic_id: null,
    topic_title: null,
    title: overrides.id,
    description: null,
    completed: false,
    completed_at: null,
    priority: 0,
    expected_turns: null,
    due_at: null,
    position: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    last_activity_at: null,
    project: null,
    project_ids: [],
    subtask_count: 0,
    session_count: 0,
    current_turns: 0,
    progress: null,
    ...overrides,
  };
}
