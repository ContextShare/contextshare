import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Table } from '@cdk/table';
import { BoardColumns, BoardTable } from '@/components/tasks/board/board-columns';

const h = React.createElement;
beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { vi.unstubAllGlobals(); });

it('shares default board widths across headings before client preferences hydrate', () => {
  const getItem = vi.fn(() => JSON.stringify({ Task: 402, Project: -1, Updated: 144, Due: 2000 }));
  vi.stubGlobal('localStorage', { getItem });
  const html = renderToStaticMarkup(h(BoardColumns, {
    storageKey: 'pcp_board_columns:member:board',
    children: [false, true].map(chronological =>
      h(BoardTable, { key: String(chronological), chronological, children: 'row' })),
  }));
  expect(getItem).not.toHaveBeenCalled();
  expect(html).toContain('--board-columns:320px 160px 116px 64px 80px 76px 96px');
  expect(html.match(/aria-label="Resize Task column"/g)).toHaveLength(2);
  expect(html.match(/aria-label="Resize (?:Updated|Started) column"[^>]*aria-valuenow="96"/g)).toHaveLength(2);
});

function comparison() {
  return renderToStaticMarkup(h(Table, {
    storageKey: 'pcp_stats_columns', label: 'Session comparison', busy: true, caption: 'By session',
    className: 'block w-full table-fixed lg:table', headClassName: 'hidden lg:table-header-group',
    columns: [
      { key: 'title', label: 'Session', min: 144, initial: 220, sort: 'ascending' as const,
        header: h('button', { type: 'button' }, 'Sort by session') },
      { key: 'tokens', label: 'Total tokens', min: 90, initial: 112, header: 'Total tokens' },
    ],
    children: h('tr', null, h('th', { scope: 'row' }, 'Example'), h('td', null, '25')),
  }));
}

it('renders accessible controls beside sortable headers and keeps narrow rows fluid', () => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ tokens: 136, title: 1, hidden: 180 }) });
  const html = comparison();
  expect(html).toContain('--table-width:332px');
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('<caption class="sr-only">By session</caption>');
  expect(html).toContain('hidden lg:table-column-group');
  expect(html).toContain('hidden lg:table-header-group');
  expect(html).toMatch(/aria-sort="ascending"[^>]*><button[^>]*>Sort by session<\/button><span role="separator"/);
  expect(html).toMatch(/aria-label="Resize Total tokens column"[^>]*aria-orientation="vertical"[^>]*aria-valuenow="112"/);
  expect(html).toContain('<th scope="row">Example</th>');
});
