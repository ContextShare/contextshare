import { afterEach, expect, it, vi } from 'vitest';
import { expectFragments, renderHtml } from './render-html';
import { ConnectionDialog } from '../src/components/connections/dialog';
import { ConnectionsTable } from '../src/components/connections/table';
import { canConfigure, connectionRows, connectionStatus, refreshDirectory, type Instance } from '../src/components/connections/connection';
import { WebPluginSetup } from '../src/components/connections/web-plugins';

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

it('lists browsers beside devices without inferring a confirmed branch from last use', () => {
  const token = {id: 'browser-1', name: 'Example browser', status: 'active' as const, created_at: '2026-09-01T10:00:00Z',
    expires_at: '2999-12-30T00:00:00Z', last_used_at: '2026-12-30T10:00:00Z'};
  const instances = connectionRows([row], [{
    id: 'chatgpt', name: 'ChatGPT', scope: 'chatgpt:import',
    tokens: [token, {...token, id: 'browser-2', last_used_at: null}, {...token, id: 'browser-3', status: 'revoked'}],
  }]);
  expect(instances.map(item => item.id)).toEqual([row.id, 'browser-1', 'browser-3', 'browser-2']);
  const web = instances[1];
  expect(canConfigure(web)).toBe(false);
  expect(web.last_confirmed_sync_at).toBeNull();
  expect(connectionStatus(web)).toBe('Active');
  expect(connectionStatus(instances[2])).toBe('Disconnected');
  expect(connectionStatus(instances[3])).toBe('Unused');
  const [expired] = connectionRows([], [{id: 'chatgpt', name: 'ChatGPT', scope: 'chatgpt:import',
    tokens: [{...token, status: 'expired'}]}]);
  expect(connectionStatus(expired, Date.parse(token.created_at))).toBe('Expired');
  const markup = renderHtml(ConnectionsTable, {...table, instances});
  expectFragments(markup, 'ChatGPT', 'Web plugin', 'Last used', 'Unused', 'id="plugin-browser-1"');
  expect(markup).not.toContain('Rename Example browser');
  const read = renderHtml(ConnectionDialog, {...dialog, row: web});
  expectFragments(read, 'Import only', 'Last used', 'Connection ID');
  expect(read).not.toMatch(/activity reports|Save settings|Last confirmed sync/);
  expectFragments(renderHtml(ConnectionDialog, {...dialog, row: web, disconnect: true}), 'Confirm disconnect', 'Imported conversations');
});

it('keeps a device draft reachable across partial poll failures and honors an empty successful response', () => {
  const initial = refreshDirectory(null, table);
  const partial = refreshDirectory(initial, undefined, [{id: 'chatgpt', name: 'ChatGPT', scope: 'chatgpt:import', tokens: []}]);
  expect(partial.devices).toBe(table);
  const instances = connectionRows(partial.devices!.instances, partial.providers);
  expectFragments(renderHtml(ConnectionsTable, {...table, instances, editor: {row, mode: 'rename'}}), 'Cancel rename');
  const updated = refreshDirectory(partial, {instances: [], release: table.release});
  expect(updated.providers).toBe(partial.providers);
  expect(updated.devices?.instances).toEqual([]);
});

it('offers install and history import before a browser has connected', () => {
  const markup = renderHtml(WebPluginSetup, {provider: 'chatgpt'});
  expectFragments(markup, 'ChatGPT web plugin', 'Sync → Bind', 'href="/contextshare-chatgpt.user.js"',
    'href="https://chatgpt.com/"', 'href="#chatgpt-import"');
  expect(markup).not.toContain('pcp_cgpt_');
});

it('renders one table row per instance with a descending sync header and device actions', () => {
  const markup = renderHtml(ConnectionsTable, {
    ...table, instances: [row, { ...row, id: 'pin_old', revoked: true, outdated: false }],
  });
  expectFragments(markup,
    '<table aria-label="Connections"', 'aria-label="Resize Last sync column"',
    'aria-sort="descending"', 'id="plugin-pin_test"', 'Just added',
    'aria-label="Rename Home server"', 'href="/release"', '2 pending failures',
    'Disconnected', '>Details</button>',
  );
  expect(markup.match(/<th scope="row"/g)).toHaveLength(2);
  expect(markup.match(/>Edit<\/button>/g)).toHaveLength(1);
  expect(markup.match(/>Disconnect<\/button>/g)).toHaveLength(1);
});

it('keeps the original name while editing across a poll and only renders a single editable field', () => {
  const markup = renderHtml(ConnectionsTable, {
    ...table, instances: [{ ...row, revision: 2, label: 'Changed elsewhere' }], editor: { row, mode: 'rename' },
  });
  expect(markup.match(/<input/g)).toHaveLength(1);
  expectFragments(markup, 'value="Home server"', 'aria-label="Save name"', 'aria-label="Cancel rename"');
  expect(markup).not.toContain('Changed elsewhere');
});

it('opens detailed sync settings with tooltips, fixed IDs and scoped reporting', () => {
  const markup = renderHtml(ConnectionDialog, dialog);
  expectFragments(markup, '<dialog', 'aria-label="About Sync settings"');
  expect(markup).not.toContain('role="tooltip"');
  expectFragments(markup, 'pin_test', 'device-123');
  expect(markup).not.toMatch(/value="(device-123|pin_test)"/);
  expect(markup).toMatch(/type="number".*min="30".*max="300".*value="60"/);
  expect(markup).toContain('Allow Codex activity reports');
  expect(renderHtml(ConnectionDialog, {
    ...dialog, row: { ...row, session_id: 'scope' },
  })).not.toContain('Allow Codex activity reports');
});

it.each([{ revoked: true }, { client_type: 'manual' }, { expires_at: null }])('shows read-only details when sync settings are unsupported (%o)', patch => {
  const markup = renderHtml(ConnectionDialog, { ...dialog, row: { ...row, ...patch } });
  expect(markup).toContain('Instance ID');
  expect(markup).not.toContain('Save settings');
  expect(markup).not.toContain('Allow Codex activity reports');
});

it('keeps disconnection separate from sync settings and requires explicit confirmation', () => {
  const markup = renderHtml(ConnectionDialog, { ...dialog, disconnect: true });
  expectFragments(markup, 'Confirm disconnect', 'Cancel');
  expect(markup).not.toContain('Save settings');
});

it('uses the last check-in for liveness even when the last upload was much earlier', () => {
  const seen = Date.parse(row.last_seen_at!);
  expect(connectionStatus(row, seen + 180_000)).toBe('Connected');
  expect(connectionStatus(row, seen + 180_001)).toBe('Offline');
  expect(connectionStatus({ ...row, last_seen_at: null }, seen)).toBe('Awaiting contact');
  expect(connectionStatus({ ...row, revoked: true, expires_at: null }, seen)).toBe('Disconnected');
});
