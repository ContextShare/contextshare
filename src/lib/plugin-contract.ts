import { z } from 'zod';

export const PLUGIN_VERSION = '0.4.28';
export const PLUGIN_PROTOCOL = 1;
export const PLUGIN_CAPABILITIES = ['settings.pull.v1', 'session.merge.v1', 'sync.receipt.v1', 'diagnostics.codes.v1'];
export const pluginConfigSchema = z.object({
  schema_version: z.literal(1),
  // Model selection is local/session-scoped in the MVP. Null means unknown and
  // must never cause a local Codex config overwrite.
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/).nullable().default(null),
  reasoning_effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).nullable().default(null),
  sync_enabled: z.boolean(),
  poll_seconds: z.number().int().min(30).max(300),
}).strict();
export type PluginConfig = z.infer<typeof pluginConfigSchema>;
export function normalizePluginConfig(config: PluginConfig): PluginConfig {
  return { ...config, model: null, reasoning_effort: null };
}
export function comparePluginVersions(left: string, right: string): number {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}
const versionPattern = /^\d+\.\d+\.\d+$/;
export function isPluginOutdated(installed: unknown, available: string): boolean {
  return typeof installed === 'string' && versionPattern.test(installed) && comparePluginVersions(installed, available) < 0;
}
export const diagnosticCodes = ['CONFIG_APPLIED', 'CONFIG_FAILED', 'SYNC_CONFIRMED', 'SYNC_FAILED', 'SOURCE_CHANGED', 'HANDOFF_UNVERIFIED', 'UPDATE_AVAILABLE', 'LOCAL_DRIFT'] as const;
export const pluginReportSchema = z.object({
  protocol: z.literal(1),
  plugin_version: z.string().max(64).regex(versionPattern),
  agent_version: z.string().max(80),
  platform: z.enum(['linux', 'darwin', 'win32']),
  capabilities: z.array(z.enum(['settings.pull.v1', 'session.merge.v1', 'sync.receipt.v1', 'diagnostics.codes.v1'])).max(4),
  applied_revision: z.number().int().min(0),
  sync_pending: z.number().int().min(0).default(0),
  config_state: z.enum(['applied', 'failed', 'pending']),
  effective_model: z.string().max(120).nullable(),
  // Structured codes only: no arbitrary host logs, paths, prompts, or secrets.
  diagnostics: z.array(z.object({
    code: z.enum(diagnosticCodes), at: z.string().datetime(),
    session_id: z.string().uuid().optional(),
  }).strict()).max(50),
}).strict();
export function releaseInfo() {
  return { version: PLUGIN_VERSION, protocol: PLUGIN_PROTOCOL, capabilities: PLUGIN_CAPABILITIES,
    tag: `pcp-codex-v${PLUGIN_VERSION}`,
    url: `https://github.com/ContextShare/contextshare/releases/tag/pcp-codex-v${PLUGIN_VERSION}` };
}
