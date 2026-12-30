import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionsTable } from '../src/components/tasks/detail/sessions-table';
import { ChatGPTMessageInfo } from '../src/components/dashboard/chatgpt-message';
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
  expect(html).toContain('aria-label="Resize Hosted machine column"');
  expect(html).toContain('>Project mismatch<');
  expect(html).toContain('outside the task’s linked projects');
  expect(html).not.toContain('>drift<');
  expect(html).toContain('href="/dashboard?session=test"');
  expect(html).not.toMatch(/codex:|Open in Codex|Copy resume prompt/);
});

it('opens only a canonical ChatGPT URL alongside the private recording link', () => {
  const url = 'https://chatgpt.com/c/12345678-abcd-4abc-8def-123456789012';
  const chat = {agent_name:'chatgpt-web',resume_url:url};
  const html = renderSession(chat);
  expect(html).toContain('ChatGPT Web');
  expect(html).toContain('Resume in ChatGPT');
  expect(html).toContain('href="/dashboard?session=test"');
  expect(html).toContain('href="'+url+'" target="_blank" rel="noopener noreferrer"');
  expect(html).not.toMatch(/PCP-RESUME|codex:|Sync: never|Last sync/);
  for (const resume_url of [undefined,'javascript:alert(1)',url+'?redirect=1',url+'/../escape',url.replace('.com','.com.test')])
    expect(renderSession({...chat,resume_url})).not.toContain('Resume in ChatGPT');
  expect(renderSession({...chat,agent_name:'codex'})).not.toContain(url);
});

it('labels provider and import times separately and shows only reported ChatGPT measurements', () => {
  vi.stubGlobal('React',React);
  const at = '2026-12-01T23:10:11.000Z', observedAt = '2026-12-02T12:34:56.000Z';
  const message = {id:'answer',ordinal:1,role:'assistant',content:'Answer',provider:'chatgpt',
    BaseModel:'sample-model',providerTimestamp:at,observedAt,metadataJson:{
      tool_calls:[{name:'web.search',state:'complete',duration_ms:123,arguments:'secret argument'},
        {name:'image',state:'failed',id:'private-call-id'},{name:'<script>hidden</script>'}],
      duration_ms:345,usage:{input_tokens:23,cached_tokens:0}}};
  const render = (stats:boolean,changes:object={}) => renderToStaticMarkup(React.createElement(ChatGPTMessageInfo,
    {message:{...message,...changes},stats}));
  const full=render(true);
  expect(full).toContain('sample-model');
  expect(full).toContain(at);
  expect(full).not.toContain(observedAt);
  expect(full).toContain('2 tool calls');
  expect(full).toContain('web.search · complete · 123 ms');
  expect(full).toContain('image · failed');
  expect(full).toContain('345 ms · 23 input tokens · 0 cached tokens');
  expect(full).not.toMatch(/secret argument|private-call-id|script|output tokens|total tokens/);
  expect(render(false)).toContain('web.search · complete');
  expect(render(false)).not.toMatch(/tokens| ms/);
  const old=render(true,{metadataJson:null,providerTimestamp:null,BaseModel:null});
  expect(old).toContain('Imported ');
  expect(old).toContain(observedAt);
  expect(old).not.toMatch(/unknown|tool call|tokens/);
  expect(render(false,{role:'tool',metadataJson:{tool_name:'file_search'}})).toContain('file_search');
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
