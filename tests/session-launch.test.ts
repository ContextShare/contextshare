import { describe, expect, it } from 'vitest';
import {
  canLaunchWindowsCodexApp,
  codexAppUrl,
  codexNativeSessionId,
  detectBrowserEnvironment,
} from '../src/lib/session-launch';

describe('session launch experiment', () => {
  it('only exposes a valid thread for the matching device and a permitted account', () => {
    const actor = {kind: 'user' as const, userId: 'owner', displayName: 'Owner', isAdmin: false};
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const row = {external_key: `pc:codex:${id}`, device_id: 'pc', agent_name: 'codex',
      owner_user_id: 'owner', archived: false, class: 'trusted'};
    expect(codexNativeSessionId(actor, row)).toBe(id);
    for (const change of [{device_id:'other'}, {owner_user_id:'other'}, {class:'group'}, {archived:true},
      {agent_name:'claude'}, {external_key:'pc:codex:invalid'}]) {
      expect(codexNativeSessionId(actor, {...row,...change})).toBeNull();
    }
  });

  it('recognizes Windows Firefox and Chrome', () => {
    expect(detectBrowserEnvironment({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/145.0' })).toEqual({ platform: 'windows', browser: 'firefox' });
    expect(detectBrowserEnvironment({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0.0.0 Safari/537.36' })).toEqual({ platform: 'windows', browser: 'chrome' });
  });

  it('only enables the first implementation for inactive Windows Codex sessions', () => {
    const base = { enabled: true, platform: 'windows' as const, browser: 'chrome' as const, nativeSessionId: 'thread-123', inactive: true };
    expect(canLaunchWindowsCodexApp(base)).toBe(true);
    expect(canLaunchWindowsCodexApp({ ...base, inactive: false })).toBe(false);
    expect(canLaunchWindowsCodexApp({ ...base, platform: 'macos' })).toBe(false);
    expect(codexAppUrl('thread 123')).toBe('codex://threads/thread%20123');
  });
});
