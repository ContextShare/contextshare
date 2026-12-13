'use client';

import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useLights } from '@/components/presence';
import {
  canLaunchWindowsCodexApp,
  codexAppUrl,
  detectBrowserEnvironment,
  readSessionLaunchExperiment,
  SESSION_LAUNCH_EVENT,
} from '@/lib/session-launch';
import type { Session } from '@/components/dashboard/types';

export function SessionLaunchButton({ session }: { session: Session }) {
  const lights = useLights();
  const [enabled, setEnabled] = useState(false);
  const [environment, setEnvironment] = useState<{ platform: 'windows' | 'macos' | 'linux' | 'unknown'; browser: 'firefox' | 'chrome' | 'other' }>({ platform: 'unknown', browser: 'other' });

  useEffect(() => {
    const refresh = () => {
      setEnabled(readSessionLaunchExperiment(window.localStorage));
      setEnvironment(detectBrowserEnvironment({
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        userAgentDataPlatform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform,
      }));
    };
    refresh();
    window.addEventListener(SESSION_LAUNCH_EVENT, refresh);
    return () => window.removeEventListener(SESSION_LAUNCH_EVENT, refresh);
  }, []);

  const nativeSessionId = session.codex_thread_id;
  const connection = lights.connection[session.id];
  const inactive = lights.asOf > 0 && !session.archived && connection !== 'working' && connection !== 'idle' && connection !== 'connected';
  const available = canLaunchWindowsCodexApp({ ...environment, enabled, nativeSessionId, inactive });
  if (!available || !nativeSessionId) return null;

  return (
    <a
      className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-100 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300 dark:hover:bg-sky-950/70"
      href={codexAppUrl(nativeSessionId)}
      title="Open this inactive session in the Windows Codex app"
    >
      <ExternalLink size={14} /> Restart in Codex app
    </a>
  );
}
