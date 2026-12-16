'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { SiteNav } from '@/components/site-nav';
import { Attachments } from '@/components/artifacts/explorer';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings, useComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

export default function ArtifactsPage() {
  const router = useRouter();
  const {settings, failed} = useComponentSettingsState();
  const enabled = useComponentEnabled('contextartifacts');
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    function check() {
      const auth = uiAuthHeaders();
      if (!auth.Authorization && !auth['X-PCP-CSRF']) {
        setVisible(false);
        router.replace('/login?next=/artifacts');
      } else setVisible(!document.hidden);
    }
    function hide() { setVisible(false); }
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', check);
    window.addEventListener('storage', check);
    check();
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('storage', check);
    };
  }, [router, settings]);

  return <>
    <SiteNav />
    <main className="mx-auto max-w-[92rem] space-y-5 px-4 pb-14 pt-6 text-slate-950 dark:text-slate-50 sm:px-6">
      <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-3xl">
        <FolderOpen className="text-sky-700 dark:text-sky-300" aria-hidden /> Artifacts
      </h1>
      {!visible ? null : failed ? <p role="alert">Unable to check access.{' '}
        <button className="underline" onClick={refreshComponentSettings}>Retry</button></p>
        : !settings ? <p role="status">Checking access…</p>
        : !enabled ? <p role="status">Artifacts is off.{' '}
          <Link href="/settings#components" className="underline">Manage components</Link></p>
        : <Attachments />}
    </main>
  </>;
}
