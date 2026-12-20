'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Database, KeyRound, LogIn } from 'lucide-react';
import { RecoveryLogin } from '@/components/profile/recovery-login';
import { RememberDevice } from '@/components/profile/remember-device';
import { SiteNav } from '@/components/site-nav';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { loginErrorMessage } from '@/lib/oidc-config';
import { BREAK_GLASS_STORAGE_KEY, fetchSignedInUser } from '@/lib/client-auth';
import { loginDestination } from '@/lib/login-entry';
import { fetchSetupStatus, type SetupStatus } from '@/lib/setup-status';
import { sanitizeReturnTo } from '@/lib/return-to';

interface AuthConfig {
  oidc_enabled: boolean;
  oidc_error: string | null;
  break_glass_enabled: boolean;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [errorDocsUrl, setErrorDocsUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [setup, setSetup] = useState<SetupStatus['state'] | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const adminRequested = searchParams.get('method') === 'admin';
  const authError = searchParams.get('auth_error');
  const safeNext = sanitizeReturnTo(searchParams.get('next'));

  useEffect(() => {
    loadAuthConfig();
    let active = true;
    fetchSetupStatus().then(status => { if (active) setSetup(status.state); });
    fetchSignedInUser().then(user => { if (active) setSignedIn(Boolean(user)); });
    return () => { active = false; };
  }, []);

  const destination = setup === 'ready' && !error && authConfig && signedIn === true && searchParams.get('method')!=='recovery'
    ? loginDestination({ next: safeNext, signedIn, oidc: authConfig.oidc_enabled, authError,
        manualAdmin: adminRequested && authConfig.break_glass_enabled })
    : null;
  useEffect(() => {
    if (destination) window.location.replace(destination);
  }, [destination]);

  async function loadAuthConfig() {
    try {
      const response = await fetch('/api/v1/auth/config', { cache: 'no-store' });
      const data = (await response.json()) as AuthConfig;
      setAuthConfig(data);
      // A token saved before break-glass was disabled would only cause 401s.
      if (!data.break_glass_enabled) localStorage.removeItem(BREAK_GLASS_STORAGE_KEY);
    } catch (err) {
      setAuthConfig({
        oidc_enabled: false,
        oidc_error: diagnosticMessage({ consequence: 'Unable to sign in', moduleProcess: 'login page / auth configuration probe', cause: `browser could not reach /api/v1/auth/config; ${errorCause(err)}` }),
        break_glass_enabled: false,
      });
    }
  }

  /**
   * Validates the admin token with the API before saving it locally and opening
   * the dashboard. This keeps the login button from bypassing authentication.
   */
  async function submitToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = token.trim();
    if (!candidate) {
      setError('Unable to log in: user authentication / admin token form - admin token is required');
      setErrorDocsUrl('');
      return;
    }

    setLoading(true);
    setError('');
    setErrorDocsUrl('');
    try {
      const response = await fetch('/api/v1/auth/check', {
        headers: { Authorization: `Bearer ${candidate}` },
      });
      const data = await readJsonResponse(response, {
        consequence: 'Unable to log in',
        moduleProcess: 'user authentication / admin token check request',
        fallbackCause: 'auth check endpoint did not return JSON',
      });

      if (!response.ok || data.error) {
        setError(data.error || 'Unable to log in: user authentication / admin token check request - token was not accepted');
        setErrorDocsUrl(data.docs_url || '');
        return;
      }

      localStorage.setItem(BREAK_GLASS_STORAGE_KEY, candidate);
      router.replace(safeNext);
    } catch (err) {
      setError(diagnosticMessage({
        consequence: 'Unable to log in',
        moduleProcess: 'user authentication / admin token check request',
        cause: `browser could not reach /api/v1/auth/check or parse its response; ${errorCause(err)}`,
      }));
      setErrorDocsUrl('');
    } finally {
      setLoading(false);
    }
  }

  if (!setup || !authConfig || signedIn === null || destination) {
    return (
      <div className="rounded-md border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-soft dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
        {destination ? 'Redirecting…' : 'Checking sign-in…'}
      </div>
    );
  }

  if (setup === 'first-run') {
    return (
      <div className="w-full space-y-4 rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Database size={22} aria-hidden />Setup required</h1>
        <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
          Initialize the database on the Server status page before signing in.
        </p>
        <Link className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white dark:bg-sky-400 dark:text-slate-950"
          href="/server-status" prefetch={false}>
          Server status <ArrowRight size={16} aria-hidden />
        </Link>
      </div>
    );
  }

  const oidcCard = (
    <div className="space-y-4">
    <div className="rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-md bg-slate-950 p-3 text-white dark:bg-sky-400 dark:text-slate-950">
          <LogIn size={22} />
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Sign in</p>
          <h1 className="text-xl font-semibold text-slate-950 dark:text-white">Sign in with Casdoor</h1>
        </div>
      </div>
      {authError && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          <p>{`Unable to sign in: OIDC login / callback - ${loginErrorMessage(authError)} (${authError})`}</p>
        </div>
      )}
      {authConfig.oidc_enabled ? (
        <>
          <p className="mb-4 text-sm leading-6 text-slate-600 dark:text-slate-300">
            Sign in with your organization’s identity provider to access your ContextShare account.
          </p>
          <form method="post" action="/auth/login" className="space-y-4">
            <input type="hidden" name="next" value={safeNext} />
            <RememberDevice />
            <button type="submit" className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300">
              Continue with Casdoor <ArrowRight size={16} />
            </button>
          </form>
        </>
      ) : (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          {authConfig.oidc_error}
        </div>
      )}
    </div>
    <RecoveryLogin next={safeNext} />
    </div>
  );

  if (!authConfig.break_glass_enabled) return oidcCard;

  return (
    <div className="w-full space-y-6">
      {(authError || !adminRequested) && oidcCard}
    <form className="rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900" onSubmit={submitToken}>
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-md bg-slate-950 p-3 text-white dark:bg-sky-400 dark:text-slate-950">
          <KeyRound size={22} />
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Break-glass admin login</p>
          <h1 className="text-xl font-semibold text-slate-950 dark:text-white">Enter admin token</h1>
        </div>
      </div>

      <p className="mb-4 text-sm leading-6 text-slate-600 dark:text-slate-300">
        Use your configured admin token, or paste the first-login token PCP printed in the server logs if you have not replaced it.
      </p>

      {error && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          <p>{error}</p>
          {errorDocsUrl && (
            <a className="mt-2 inline-flex font-medium underline" href={errorDocsUrl} rel="noreferrer" target="_blank">
              How to find or reset the admin token
            </a>
          )}
        </div>
      )}

      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Admin token</span>
        <input
          className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:ring-sky-950"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="Paste admin token"
          type="password"
        />
      </label>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:-translate-y-0.5 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300"
          disabled={loading}
          type="submit"
        >
          {loading ? 'Checking...' : 'Continue'} <ArrowRight size={16} />
        </button>
        <Link className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800" href="/">
          <ArrowLeft size={16} /> Back
        </Link>
      </div>
    </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
      <SiteNav />
      <section className="mx-auto flex max-w-xl px-4 py-12 sm:px-6">
        <Suspense fallback={<div className="text-sm text-slate-500 dark:text-slate-400">Loading login...</div>}>
          <LoginForm />
        </Suspense>
      </section>
    </main>
  );
}
