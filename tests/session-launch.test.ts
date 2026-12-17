import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as issue } from '../src/app/api/v1/tasks/[id]/launch/route';
import { POST as redeem } from '../src/app/api/v1/plugin/task-launch/route';
import { CopyTaskId } from '../src/components/tasks/copy-task-id';
import { ResourcesPanel } from '../src/components/tasks/detail/resources-panel';

afterEach(() => { vi.unstubAllGlobals(); });

describe('local-only agent startup', () => {
  it('retires issuance and redemption without exposing a capability', async () => {
    for (const post of [issue, redeem]) {
      const response = await post();
      expect(response.status).toBe(410);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toEqual({code:'REMOTE_LAUNCH_RETIRED',error:expect.any(String)});
    }
  });

  it('offers a task ID with no desktop link or executable payload', () => {
    vi.stubGlobal('React', React);
    const render = (id: string) => renderToStaticMarkup(React.createElement(CopyTaskId, {id}));
    expect(render('tsk_example')).toContain('Copy task ID');
    expect(render('tsk_example')).not.toContain('href=');
    expect(render('tsk_example\nrun a command')).toBe('');
  });

  it('shows local resources and legacy executable URIs only as text', () => {
    vi.stubGlobal('React', React);
    const html = renderToStaticMarkup(React.createElement(ResourcesPanel, {
      busy: false, onAdd: async () => false, onRemove: vi.fn(),
      resources: ['codex://threads/x', 'file:///x', 'javascript:alert(1)', 'https://example.org/'].map(url =>
        ({ id:url, url, title:'Reference', kind:'doc' as const, source:'human' as const, created_at:'' })),
    }));
    expect(html.match(/href="[^"]*"/g)).toEqual(['href="https://example.org/"']);
  });
});
