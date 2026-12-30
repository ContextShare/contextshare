import { createElement as h } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { expectFragments, renderHtml } from './render-html';
import { Table } from '@cdk/table';
import { BoardColumns, boardSorting, BoardTable } from '@/components/tasks/board/board-columns';

afterEach(() => { vi.unstubAllGlobals(); });

it('shares default board widths across headings before client preferences hydrate', () => {
  const getItem = vi.fn(() => JSON.stringify({ Task: 402, Project: -1, Updated: 144, Due: 2000 }));
  vi.stubGlobal('localStorage', { getItem });
  const html = renderHtml(BoardColumns, {
    storageKey: 'pcp_board_columns:member:board',
    children: (['updated', 'started'] as const).map(key =>
      h(BoardTable, { key, sorting: boardSorting(key, key === 'started' ? 'asc' : 'desc', vi.fn()), children: 'row' })),
  });
  expect(getItem).not.toHaveBeenCalled();
  expect(html).toContain('--board-columns:320px 160px 116px 64px 80px 76px 96px');
  expect(html.match(/aria-label="Resize Task column"/g)).toHaveLength(2);
  expect(html.match(/aria-label="Resize (?:Updated|Started) column"[^>]*aria-valuenow="96"/g)).toHaveLength(2);
  expect(html.match(/aria-label="Sort by (?:task|project|urgent|progress|updated|started)"/g)).toHaveLength(10);
  expect(html).not.toMatch(/aria-label="Sort by (?:due|sessions)"/);
  expectFragments(html, 'Sorted ascending', 'Sorted descending');
});

function comparison() {
  return renderHtml(Table, {
    storageKey: 'pcp_stats_columns', label: 'Session comparison', busy: true, caption: 'By session',
    className: 'block w-full table-fixed lg:table', headClassName: 'hidden lg:table-header-group',
    columns: [
      { key: 'title', label: 'Session', min: 144, initial: 220, sort: 'ascending' as const,
        header: h('button', { type: 'button' }, 'Sort by session') },
      { key: 'tokens', label: 'Total tokens', min: 90, initial: 112, header: 'Total tokens' },
    ],
    children: h('tr', null, h('th', { scope: 'row' }, 'Example'), h('td', null, '25')),
  });
}

it('renders accessible controls beside sortable headers and keeps narrow rows fluid', () => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ tokens: 136, title: 1, hidden: 180 }) });
  const html = comparison();
  expectFragments(html,
    '--table-width:332px', 'aria-busy="true"',
    '<caption class="sr-only">By session</caption>', 'hidden lg:table-column-group',
    'hidden lg:table-header-group', '<th scope="row">Example</th>',
  );
  expect(html).toMatch(/aria-sort="ascending"[^>]*><button[^>]*>Sort by session<\/button><span role="separator"/);
  expect(html).toMatch(/aria-label="Resize Total tokens column"[^>]*aria-orientation="vertical"[^>]*aria-valuenow="112"/);
});
