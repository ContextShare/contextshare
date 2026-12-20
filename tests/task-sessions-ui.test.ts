import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionsTable } from '../src/components/tasks/detail/sessions-table';
import * as presence from '../src/components/presence';
import { presenceLights } from '../src/lib/presence';
import type { TaskSession } from '../src/lib/task-types';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function renderSession(overrides: Partial<TaskSession> = {}) {
  vi.stubGlobal('React', React);
  const session: TaskSession = {
    id: 'test', title: 'Example', context_title: null, health: 'drift', run_count: 1,
    hosted_machine: null, agent_name: null, last_updated: null,
    project_id: 'other', project_name: 'Other', session_url: '/dashboard?session=test',
    sync_state: 'never', sync_cursor: 0, sync_confirmed_at: null, sync_attempted_at: null, sync_last_error: null,
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(SessionsTable, {
    sessions: [session], busy: false, onUnlink: vi.fn(), onGenerateLink: vi.fn(),
  }));
}

it('labels a task session project mismatch separately from context drift', () => {
  const html = renderSession();
  expect(html).toContain('>Project mismatch<');
  expect(html).toContain('outside the task’s linked projects');
  expect(html).not.toContain('>drift<');
  expect(html).toContain('href="/dashboard?session=test"');
  expect(html).not.toMatch(/codex:|Open in Codex|Copy resume prompt/);
});

it('keeps activity and the latest confirmed sync current independently of the task snapshot', () => {
  const snapshot = {last_updated: '2026-12-20T08:50:00.000Z', sync_confirmed_at: '2026-12-20T08:51:00.000Z'};
  const seen = Date.parse('2026-12-20T08:57:45.000Z');
  const receipt = seen - 71_000;
  const poll = (at: number, confirmedAt: number, activity: 'working' | 'idle') => presenceLights([{
    id: 'test', taskId: null, seenAt: new Date(at), state: 'unsynced', activity,
    sync: {state: 'queued', cursor: 4, confirmedAt, attemptedAt: at - 3000, lastError: null},
  }], [], at + 500);
  const useLights = vi.spyOn(presence, 'useLights').mockReturnValue(poll(seen, receipt, 'working'));
  const rendered = () => renderSession(snapshot);
  const dates = (html: string) => Array.from(html.matchAll(/dateTime="([^"]+)"/gi), m => Date.parse(m[1]));
  expect(rendered()).toContain('Last active');
  expect(rendered()).toContain('Last sync');
  expect(dates(rendered())).toEqual([seen, receipt]);
  useLights.mockReturnValue(poll(seen + 5000, receipt, 'working'));
  expect(dates(rendered())).toEqual([seen + 5000, receipt]);
  useLights.mockReturnValue(poll(seen + 10_000, seen + 9000, 'idle'));
  expect(rendered()).toContain('Last message');
  expect(rendered()).not.toContain('Last active');
  expect(dates(rendered())).toEqual([Date.parse(snapshot.last_updated), seen + 9000]);
  useLights.mockReturnValue(presenceLights([], [], 0));
  expect(dates(rendered())).toEqual([Date.parse(snapshot.last_updated), Date.parse(snapshot.sync_confirmed_at)]);
});
