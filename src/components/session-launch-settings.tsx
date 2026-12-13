'use client';

import { useEffect, useState } from 'react';
import {
  detectBrowserEnvironment,
  readSessionLaunchExperiment,
  SESSION_LAUNCH_EVENT,
  writeSessionLaunchExperiment,
  type BrowserFamily,
  type BrowserPlatform,
} from '@/lib/session-launch';

export function SessionLaunchSettings() {
  const [enabled, setEnabled] = useState(false);
  const [environment, setEnvironment] = useState<{ platform: BrowserPlatform; browser: BrowserFamily }>({ platform: 'unknown', browser: 'other' });

  useEffect(() => {
    setEnabled(readSessionLaunchExperiment(window.localStorage));
    setEnvironment(detectBrowserEnvironment({ userAgent: navigator.userAgent, platform: navigator.platform, userAgentDataPlatform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform }));
  }, []);

  function update(next: boolean) {
    if (!windowsBrowser) return;
    writeSessionLaunchExperiment(window.localStorage, next);
    setEnabled(next);
    window.dispatchEvent(new Event(SESSION_LAUNCH_EVENT));
  }

  const windowsBrowser = environment.platform === 'windows' && (environment.browser === 'firefox' || environment.browser === 'chrome');
  return (
    <section className="rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900">
      <h2 className="mb-2 text-lg font-semibold text-slate-950 dark:text-white">Experimental session launch</h2>
      <label className="flex items-start gap-3 text-sm">
        <input className="mt-1 accent-sky-600" type="checkbox" checked={enabled && windowsBrowser} disabled={!windowsBrowser} onChange={(event) => update(event.target.checked)} />
        <span>
          <span className="block font-medium">Show app resume controls</span>
          <span className="mt-1 block text-slate-600 dark:text-slate-300">When enabled, inactive remote Codex sessions can offer a user-initiated handoff to the Windows Codex app.</span>
        </span>
      </label>
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        {windowsBrowser
          ? 'This browser can try the Windows Codex app protocol. The app must be installed and registered for codex:// links.'
          : 'The Windows Codex app handoff is disabled on this platform or browser. Firefox and Chrome on Windows are the supported experiment targets.'}
      </p>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">VS Code and Claude Code resume controls stay hidden until their installed-client and resume-command contracts can be detected reliably.</p>
    </section>
  );
}
