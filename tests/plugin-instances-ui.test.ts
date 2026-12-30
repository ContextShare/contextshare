import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectionDialog } from '../src/components/connections/dialog';
import { ConnectionsTable } from '../src/components/connections/table';
import { connectionStatus, type Instance } from '../src/components/connections/connection';

beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { vi.unstubAllGlobals(); });

const row: Instance = {
  id: 'pin_test', label: 'Home server', device_id: 'device-123', client_type: 'plugin', purpose: 'upload',
  revoked: false, revision: 1, expires_at: '2999-12-30T00:00:00Z', session_id: null,
  last_seen_at: '2026-10-11T10:00:00Z', last_confirmed_sync_at: '2026-10-10T10:00:00Z',
  desired_config: { schema_version: 1, sync_enabled: true, poll_seconds: 60, model: null, reasoning_effort: null },
  report: { plugin_version: '1.0.0', sync_pending: 2 }, outdated: true,
};
const controls = { busy: false, error: '' };
const table = {
  ...controls, instances: [row], release: { version: '1.0.1', url: '/release' }, highlight: row.id,
  editor: null, edit: vi.fn(), rename: vi.fn(),
};
const dialog = {
  ...controls, row, disconnect: false, sessions: [], close: vi.fn(), save: vi.fn(), authorize: vi.fn(),
};

it('renders one table row per instance with a descending sync header and device actions', () => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionsTable, {
    ...table, instances: [row, { ...row, id: 'pin_old', revoked: true, outdated: false }],
  }));
  expect(markup).toContain('<table aria-label="Connections"');
  expect(markup).toContain('aria-label="Resize Last sync column"');
  expect(markup).toContain('aria-sort="descending"');
  expect(markup.match(/<th scope="row"/g)).toHaveLength(2);
  expect(markup).toContain('id="plugin-pin_test"');
  expect(markup).toContain('Just added');
  expect(markup).toContain('aria-label="Rename Home server"');
  expect(markup).toContain('href="/release"');
  expect(markup).toContain('2 pending failures');
  expect(markup.match(/>Edit<\/button>/g)).toHaveLength(1);
  expect(markup.match(/>Disconnect<\/button>/g)).toHaveLength(1);
  expect(markup).toContain('Disconnected');
  expect(markup).toContain('>Details</button>');
});

it('keeps the original name while editing across a poll and only renders a single editable field', () => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionsTable, {
    ...table, instances: [{ ...row, revision: 2, label: 'Changed elsewhere' }], editor: { row, mode: 'rename' },
  }));
  expect(markup.match(/<input/g)).toHaveLength(1);
  expect(markup).toContain('value="Home server"');
  expect(markup).toContain('aria-label="Save name"');
  expect(markup).toContain('aria-label="Cancel rename"');
  expect(markup).not.toContain('Changed elsewhere');
});

it('opens detailed sync settings with tooltips, fixed IDs and scoped reporting', () => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionDialog, dialog));
  expect(markup).toContain('<dialog');
  expect(markup).toContain('aria-label="About Sync settings"');
  expect(markup).not.toContain('role="tooltip"');
  expect(markup).toContain('pin_test');
  expect(markup).toContain('device-123');
  expect(markup).not.toMatch(/value="(device-123|pin_test)"/);
  expect(markup).toMatch(/type="number".*min="30".*max="300".*value="60"/);
  expect(markup).toContain('Allow Codex activity reports');
  expect(renderToStaticMarkup(React.createElement(ConnectionDialog, {
    ...dialog, row: { ...row, session_id: 'scope' },
  }))).not.toContain('Allow Codex activity reports');
});

it.each([{ revoked: true }, { client_type: 'manual' }, { expires_at: null }])('shows read-only details when sync settings are unsupported (%o)', patch => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionDialog, { ...dialog, row: { ...row, ...patch } }));
  expect(markup).toContain('Instance ID');
  expect(markup).not.toContain('Save settings');
  expect(markup).not.toContain('Allow Codex activity reports');
});

it('keeps disconnection separate from sync settings and requires explicit confirmation', () => {
  const markup = renderToStaticMarkup(React.createElement(ConnectionDialog, { ...dialog, disconnect: true }));
  expect(markup).toContain('Confirm disconnect');
  expect(markup).toContain('Cancel');
  expect(markup).not.toContain('Save settings');
});

it('uses the last check-in for liveness even when the last upload was much earlier', () => {
  const seen = Date.parse(row.last_seen_at!);
  expect(connectionStatus(row, seen + 180_000)).toBe('Connected');
  expect(connectionStatus(row, seen + 180_001)).toBe('Offline');
  expect(connectionStatus({ ...row, last_seen_at: null }, seen)).toBe('Awaiting contact');
  expect(connectionStatus({ ...row, revoked: true, expires_at: null }, seen)).toBe('Disconnected');
});
