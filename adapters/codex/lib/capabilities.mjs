import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from './approval-input.mjs';
import { json, load, origin, VERSION } from './instance.mjs';
import { isUpgrade } from './watch-target.mjs';

// Consent is account-specific. Neither a public component list nor a previous
// check-in proves that this connection can still submit a question.
export async function capabilities(cfg, settings, request = fetch) {
  const unavailable = { approvals: 'unavailable' };
  if (!settings?.instance_id || !settings.device_id) return unavailable;
  try {
    const response = await request(origin(cfg.baseUrl) + '/api/v1/plugin/capabilities', {
      method: 'GET', headers: { authorization: 'Bearer ' + cfg.token }, redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(3000),
    });
    if (response.status !== 200) return unavailable;
    const data = await response.json();
    if (data.instance_id !== settings.instance_id || data.device_id !== settings.device_id) return unavailable;
    if (cfg.configFile) {
      const current = await load(cfg.configFile);
      const active = await json(join(cfg.stateDir, 'settings.json'), null);
      if (current.baseUrl !== cfg.baseUrl || current.token !== cfg.token || current.stateDir !== cfg.stateDir ||
          active?.instance_id !== data.instance_id || active.device_id !== data.device_id ||
          active.config?.sync_enabled !== settings.config?.sync_enabled) return unavailable;
    }
    const { approval, release } = data;
    const enabled = approval?.id === 'contextapproval' && approval.contract === 'decision.wait.v1' &&
      approval.enabled === true && settings.config?.sync_enabled === true &&
      settings.purpose === 'upload' && !settings.session_id && ['plugin','helper'].includes(settings.client_type);
    // Never copy server-controlled URLs, descriptions or instructions into a prompt.
    const version = release?.version;
    const update = release?.protocol === 1 && isUpgrade(version, VERSION) &&
      release.tag === 'pcp-codex-v' + version ? version : undefined;
    return { approvals: enabled ? 'enabled' : 'disabled', update };
  } catch {
    return unavailable;
  }
}

// SessionStart and UserPromptSubmit can run in several windows at once.
// Reserve a single notice per enrolled device and release, never an approval.
export async function claimUpdateNotice(cfg, settings, version) {
  if (!isUpgrade(version, VERSION)) return false;
  const key = hash([cfg.baseUrl, settings.instance_id, settings.device_id, version]);
  const directory = join(cfg.stateDir, 'update-notices');
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, key), version, { flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
