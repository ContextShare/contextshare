import type { PluginConfig } from '@/lib/plugin-contract';
import type { WebPlugin, WebPluginToken } from '@/lib/web-plugins-contract';

export type Instance = {
  id: string;
  label: string;
  device_id: string;
  revision: number;
  revoked: boolean;
  client_type: string;
  purpose: string;
  session_id: string | null;
  expires_at: string | null;
  desired_config: PluginConfig;
  last_seen_at: string | null;
  last_confirmed_sync_at: string | null;
  outdated: boolean;
  report: { plugin_version?: string; agent_version?: string; sync_pending?: number };
};
export type Session = { id: string; title: string };
export type Release = { version: string; url: string };
export type DeviceList = { instances: Instance[]; release: Release };
export type Directory = { devices?: DeviceList; providers: WebPlugin[] };

// Independent polls can fail separately. Keep an in-progress rename mounted
// until the device endpoint actually confirms that the row is gone.
export function refreshDirectory(previous: Directory | null, devices?: DeviceList, providers?: WebPlugin[]): Directory {
  return { devices: devices ?? previous?.devices, providers: providers ?? previous?.providers ?? [] };
}
export type WebConnection = Pick<Instance, 'id' | 'label' | 'revoked' | 'expires_at' | 'last_seen_at'> & {
  provider: WebPlugin['id'];
  expired: boolean;
  name: string;
  created: string;
  last_confirmed_sync_at: null;
};
export type Connection = Instance | WebConnection;
export type Editor = { mode: 'rename'; row: Instance } | { mode: 'settings' | 'disconnect'; row: Connection };
export type Change = { label: string } | { config: PluginConfig } | { revoke: true };

function browserConnection(provider: WebPlugin, token: WebPluginToken): WebConnection {
  return {
    id: token.id, label: token.name, provider: provider.id, name: provider.name, created: token.created_at,
    revoked: token.status === 'revoked', expired: token.status === 'expired',
    expires_at: token.expires_at, last_seen_at: token.last_used_at,
    // Import activity does not prove that the final branch received a receipt.
    last_confirmed_sync_at: null,
  };
}

export function connectionRows(instances: Instance[], providers: WebPlugin[]): Connection[] {
  const browsers = providers.flatMap(provider => provider.tokens.map(token => browserConnection(provider, token)));
  const time = (date: string | null) => date ? Date.parse(date) : 0;
  return [...instances, ...browsers].sort((a, b) =>
    time(b.last_confirmed_sync_at) - time(a.last_confirmed_sync_at) || time(b.last_seen_at) - time(a.last_seen_at));
}

export function connectionStatus(row: Connection, now = Date.now()) {
  if (row.revoked) return 'Disconnected';
  if (('provider' in row && row.expired) || !row.expires_at || Date.parse(row.expires_at) <= now) return 'Expired';
  if ('provider' in row) return row.last_seen_at ? 'Active' : 'Unused';
  if (row.client_type === 'manual') return 'Valid';
  if (!row.last_seen_at) return 'Awaiting contact';
  return now - Date.parse(row.last_seen_at) > row.desired_config.poll_seconds * 3000 ? 'Offline' : 'Connected';
}

export function canConfigure(row: Connection) {
  return !('provider' in row) && !row.revoked && row.client_type !== 'manual' && connectionStatus(row) !== 'Expired';
}

export const when = (value: string | null) => value ? new Date(value).toLocaleString() : 'Never';
