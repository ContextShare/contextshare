'use client';

import { type FormEvent, useState } from 'react';
import { BREAK_GLASS_STORAGE_KEY } from '@/lib/client-auth';
import { sanitizeReturnTo } from '@/lib/return-to';

export function RecoveryLogin({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const field = event.currentTarget.querySelector('input');
    if (!field || !field.value.trim()) return;
    const token = field.value.trim();
    field.value = '';
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/auth/recovery', {
        method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-ContextShare-Recovery': '1' },
        body: JSON.stringify({ token }),
      });
      if (!response.ok || !(await response.json()).signed_in) {
        setMessage('Account recovery could not verify this sign-in. Check the token or wait 15 minutes after repeated attempts.');
        return;
      }
      try { localStorage.removeItem(BREAK_GLASS_STORAGE_KEY); } catch { /* browser storage disabled */ }
      window.location.replace(sanitizeReturnTo(next));
    } catch {
      setMessage('Sign-in could not be confirmed. Reload the page to check your session before retrying account recovery.');
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby="recovery-login" className="w-full rounded-lg border border-slate-200 bg-white p-5 text-sm dark:border-slate-700 dark:bg-slate-900">
    <h2 id="recovery-login" className="text-base font-semibold">Use a recovery token</h2>
    <p className="my-2 leading-6 text-slate-600 dark:text-slate-300">If your sign-in provider is unavailable, enter the one-time token you saved from Profile. This session lasts one hour. Access changes and approvals require a provider sign-in.</p>
    <form onSubmit={signIn} method="post" action="/auth/recovery">
      <label className="block font-medium">Recovery token
        <input required maxLength={128} type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" disabled={busy}
          className="mt-1 w-full rounded-md border border-slate-300 bg-transparent p-2 font-mono text-base dark:border-slate-600" />
      </label>
      {message && <p role="alert" className="mt-2 text-red-700 dark:text-red-300">{message}</p>}
      <button className="mt-3 rounded-md border border-slate-300 px-4 py-2 font-medium disabled:opacity-60 dark:border-slate-600" disabled={busy} type="submit">
        {busy ? 'Checking token…' : 'Sign in with token'}
      </button>
    </form>
  </section>;
}
