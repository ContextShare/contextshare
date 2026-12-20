import type { PluginConfig } from '@/lib/plugin-contract';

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
export type Editor = { mode: 'rename' | 'settings' | 'disconnect'; row: Instance };
export type Change = { label: string } | { config: PluginConfig } | { revoke: true };

export function connectionStatus(row: Instance, now = Date.now()) {
  if (row.revoked) return 'Disconnected';
  if (!row.expires_at || Date.parse(row.expires_at) <= now) return 'Expired';
  if (row.client_type === 'manual') return 'Valid';
  if (!row.last_seen_at) return 'Awaiting contact';
  return now - Date.parse(row.last_seen_at) > row.desired_config.poll_seconds * 3000 ? 'Offline' : 'Connected';
}

export function canConfigure(row: Instance) {
  return !row.revoked && row.client_type !== 'manual' && connectionStatus(row) !== 'Expired';
}

export const when = (value: string | null) => value ? new Date(value).toLocaleString() : 'Never';
