export const SESSION_LAUNCH_EXPERIMENT_KEY = 'pcp_experiment_session_launch_v1';
export const SESSION_LAUNCH_EVENT = 'pcp:session-launch-setting-changed';

export type BrowserPlatform = 'windows' | 'macos' | 'linux' | 'unknown';
export type BrowserFamily = 'firefox' | 'chrome' | 'other';

export function detectBrowserEnvironment(input: {
  userAgent?: string;
  platform?: string;
  userAgentDataPlatform?: string;
}): { platform: BrowserPlatform; browser: BrowserFamily } {
  const ua = `${input.userAgentDataPlatform || ''} ${input.platform || ''} ${input.userAgent || ''}`.toLowerCase();
  const platform: BrowserPlatform = /windows|win32|win64/.test(ua)
    ? 'windows'
    : /macintosh|mac os|darwin/.test(ua)
      ? 'macos'
      : /linux|x11/.test(ua)
        ? 'linux'
        : 'unknown';
  const browser: BrowserFamily = /firefox|fxios/.test(ua)
    ? 'firefox'
    : /chrome|chromium|crios|edg\//.test(ua)
      ? 'chrome'
      : 'other';
  return { platform, browser };
}

/** The Codex app protocol is deliberately kept behind the experiment flag. */
export function codexAppUrl(nativeSessionId: string): string {
  return `codex://threads/${encodeURIComponent(nativeSessionId)}`;
}

export function codexNativeSessionId(actor: import('./ui-auth').UiActor, session: {
  external_key: string | null; owner_user_id: string | null; class: string;
  archived: boolean; agent_name: string | null; device_id: string | null;
}): string | null {
  if (actor.kind !== 'user' || session.archived || session.class === 'group' || session.agent_name !== 'codex') return null;
  const legacy = actor.isAdmin && !session.owner_user_id && session.class === 'unattributed';
  if (!legacy && session.owner_user_id !== actor.userId) return null;
  const key = session.external_key?.match(/^([^:]+):codex:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i);
  return key && key[1] === session.device_id ? key[2].toLowerCase() : null;
}

export function canLaunchWindowsCodexApp(input: {
  enabled: boolean;
  platform: BrowserPlatform;
  browser: BrowserFamily;
  nativeSessionId: string | null;
  inactive: boolean;
}): boolean {
  return input.enabled
    && input.platform === 'windows'
    && (input.browser === 'firefox' || input.browser === 'chrome')
    && Boolean(input.nativeSessionId)
    && input.inactive;
}

export function readSessionLaunchExperiment(storage: Storage | undefined): boolean {
  try { return storage?.getItem(SESSION_LAUNCH_EXPERIMENT_KEY) === '1'; } catch { return false; }
}

export function writeSessionLaunchExperiment(storage: Storage | undefined, enabled: boolean): void {
  try { storage?.setItem(SESSION_LAUNCH_EXPERIMENT_KEY, enabled ? '1' : '0'); } catch { /* browser storage can be unavailable */ }
}
