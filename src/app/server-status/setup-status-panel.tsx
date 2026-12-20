'use client';

import Link from 'next/link';
import { ArrowRight, Check, Clipboard, Database, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchSignedInUser, type SignedInUser } from '@/lib/client-auth';
import { fetchSetupStatus, type SetupStatus } from '@/lib/setup-status';

const action = 'inline-flex min-h-10 items-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-primary-400 dark:text-slate-950 dark:hover:bg-primary-300';
const muted = 'text-sm leading-6 text-slate-600 dark:text-slate-300';

export function SetupStatusPanel({ diagnostics }: { diagnostics: boolean }) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [initializing, setInitializing] = useState(false);
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [token, setToken] = useState('');
  const [copyStatus, setCopyStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setStatus(null);
    fetchSetupStatus(diagnostics, signal).then(result => { if (!signal.aborted) setStatus(result); });
    fetchSignedInUser().then(current => { if (!signal.aborted) setUser(current); });
    return () => controller.abort();
  }, [diagnostics, refresh]);

  async function initialize() {
    if (status?.state !== 'first-run' || initializing) return;
    setInitializing(true);
    try {
      const response = await fetch('/api/v1/setup/init', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const data = await response.json();
      if (response.ok && data?.success === true && data.initialized === true && !data.error) {
        // Keep generated secrets in memory only. Admin login validates the token separately.
        if (typeof data.ui_token === 'string' && data.ui_token) setToken(data.ui_token);
        else if (data.env_admin_token_configured !== true) throw new Error('Missing admin credential');
        setStatus({ state: 'ready', issues: status.issues });
        return;
      }
    } catch {
      // An interrupted response may already have initialized the server. Probe again before retrying.
    } finally {
      setInitializing(false);
    }
    setStatus({ state: 'unavailable', issues: [], error: 'Could not confirm initialization. Check the server status again.' });
  }

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(token);
      setCopyStatus('Token copied.');
    } catch {
      setCopyStatus('Select the token above and copy it manually.');
    }
  }

  return (
    <section aria-labelledby="setup-heading" className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 dark:border-slate-800 dark:bg-slate-900">
      <header className="flex items-center gap-3">
        <Database size={22} aria-hidden />
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">First run</p>
          <h2 id="setup-heading" className="text-xl font-semibold">Setup status</h2>
        </div>
      </header>
      {!status && <p role="status" className={muted}>Checking setup status…</p>}
      {diagnostics && !!status?.issues.length && (
        <div className="rounded-md bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <h3 className="font-medium">Deployment configuration</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 [overflow-wrap:anywhere]">
            {status.issues.map(issue => <li key={issue.key}><code>{issue.key}</code> {issue.problem}</li>)}
          </ul>
        </div>
      )}
      {status?.state === 'unavailable' && (
        <>
          <p role="alert" className="text-sm leading-6 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">
            {status.error || 'The server could not confirm setup status. Try again in a moment.'}
          </p>
          <button type="button" className={action} onClick={() => setRefresh(value => value + 1)}>
            <RefreshCw size={16} aria-hidden />Check again
          </button>
        </>
      )}
      {status?.state === 'first-run' && (
        <>
          <p className={muted}>Initialize the database to configure the first administrator credential.</p>
          <button disabled={initializing} type="button" className={action} onClick={initialize}>
            {initializing ? 'Initializing…' : 'Initialize database'} <ArrowRight size={16} aria-hidden />
          </button>
        </>
      )}
      {status?.state === 'ready' && (
        <>
          <div className="space-y-1">
            <p role="status" className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300">
              <Check size={18} aria-hidden />App initialized
            </p>
            {user && <p className={muted + ' [overflow-wrap:anywhere]'}>Signed in as {user.display_name}.</p>}
          </div>
          {token && <div className="space-y-3">
            <h3 className="font-medium">Save this admin token</h3>
            <p className={muted}>Copy it before leaving this page. Store it securely and rotate it in Settings after signing in.</p>
            <pre className="max-h-40 overflow-auto rounded-md bg-slate-100 p-3 text-sm dark:bg-slate-950">{token}</pre>
            <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 px-3 text-sm dark:border-slate-700" onClick={copyToken}>
              <Clipboard size={16} aria-hidden />Copy token
            </button>
            <p className={muted} role="status">{copyStatus}</p>
          </div>}
          <Link className={action} href={user ? '/dashboard' : token ? '/login?method=admin' : '/login'}>
            {user ? 'Open sessions' : 'Sign in'} <ArrowRight size={16} aria-hidden />
          </Link>
        </>
      )}
    </section>
  );
}
