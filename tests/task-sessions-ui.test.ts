import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionsTable } from '../src/components/tasks/detail/sessions-table';
import type { TaskSession } from '../src/lib/task-types';

afterEach(() => { vi.unstubAllGlobals(); });

it('labels a task session project mismatch separately from context drift', () => {
  vi.stubGlobal('React', React);
  const session: TaskSession = {
    id: 'test', title: 'Example', context_title: null, health: 'drift', run_count: 1,
    hosted_machine: null, agent_name: null, last_updated: null,
    project_id: 'other', project_name: 'Other', session_url: '/dashboard?session=test',
    sync_state: 'never', sync_cursor: 0, sync_confirmed_at: null, sync_attempted_at: null, sync_last_error: null,
  };
  const html = renderToStaticMarkup(React.createElement(SessionsTable, {
    sessions: [session], busy: false, onUnlink: vi.fn(), onGenerateLink: vi.fn(),
  }));
  expect(html).toContain('>Project mismatch<');
  expect(html).toContain('outside the task’s linked projects');
  expect(html).not.toContain('>drift<');
  expect(html).toContain('href="/dashboard?session=test"');
  expect(html).not.toMatch(/codex:|Open in Codex|Copy resume prompt/);
});
