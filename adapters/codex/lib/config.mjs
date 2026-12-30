import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { atomic, json, diagnostic } from './instance.mjs';

export function validate(config) {
  const keys = ['schema_version','model','reasoning_effort','sync_enabled','poll_seconds'];
  if (!config || Object.keys(config).some(k => !keys.includes(k)) || config.schema_version !== 1 ||
    (config.model != null && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(config.model || '')) ||
    (config.reasoning_effort != null && !['none','minimal','low','medium','high','xhigh','max'].includes(config.reasoning_effort)) ||
    typeof config.sync_enabled !== 'boolean' || !Number.isInteger(config.poll_seconds) || config.poll_seconds < 30 || config.poll_seconds > 300) throw Error('INVALID_SETTINGS');
  return config;
}
// A shared hook may have only the credential file, with no in-memory
// instance ID. Bind its cached labels to this specific check-in locally.
export function groupingScope(cfg,settings) {
  return createHash('sha256').update(JSON.stringify([cfg.baseUrl,cfg.token,settings.instance_id,
    settings.device_id,settings.credential_expires_at,settings.task_grouping])).digest('hex');
}

export async function applyConfig(cfg, desired) {
  validate(desired.config);
  if (!Number.isInteger(desired.revision) || desired.revision < 1) throw Error('INVALID_REVISION');
  const cacheFile = join(cfg.stateDir, 'settings.json');
  const previous = await json(cacheFile, null);
  if (previous && desired.instance_id === previous.instance_id && desired.revision < previous.revision) throw Error('CONFIG_REVISION_REGRESSED');
  // MVP settings govern sync only. Never open or rewrite Codex's local config,
  // including when an older server supplies a model policy.
  desired = { ...desired, config: { ...desired.config, model: null, reasoning_effort: null } };
  if (desired.task_grouping) desired.task_grouping_scope=groupingScope(cfg,desired);
  await atomic(cacheFile, JSON.stringify(desired));
  if (previous?.revision !== desired.revision) await diagnostic(cfg, 'CONFIG_APPLIED');
  return desired.config;
}
