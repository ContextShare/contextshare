import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checklistCounts, TaskDescription } from '../src/components/tasks/detail/task-description';

describe('Task descriptions', () => {
  beforeAll(() => { vi.stubGlobal('React', React); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('recognizes checklist lines with CRLF, indentation, optional bullets and mixed case', () => {
    expect(checklistCounts('[ ] Pending\r\n[x] Done\r  - [ ] Pending\n* [X] Complete\n\t+ [x]\tAnother'))
      .toEqual({open:2,finished:3});
    expect(checklistCounts('[]\nEmbedded [x] ignored\n[?] unknown\n[x](link)\n[ ]label\n[  ]\n> [ ] quoted'))
      .toEqual({open:0,finished:0});
    expect(checklistCounts('')).toEqual({open:0,finished:0});
  });

  it('shows a full editable checklist, escapes input and withholds the Rules link before authorization', () => {
    const stored = '[x] First\n[ ] <script>literal</script>\n[ ] Last';
    const html = renderToStaticMarkup(React.createElement(TaskDescription, {id:'task',stored,onSave:async () => true}));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Collapse description');
    expect(html).toContain('2 open');
    expect(html).toContain('1 finished');
    expect(html).toContain('&lt;script&gt;literal&lt;/script&gt;');
    expect(html).not.toContain('View task rules');
    expect(html).not.toContain('readonly');
  });

  it('leaves a plain short description unexpanded and without false action counts', () => {
    const html = renderToStaticMarkup(React.createElement(TaskDescription, {
      id:'task', stored:'Mention [ ] in prose.', onSave:async () => true,
    }));
    expect(html).toContain('Mention [ ] in prose.');
    expect(html).not.toContain('Action items');
    expect(html).not.toContain('Collapse description');
  });
});
