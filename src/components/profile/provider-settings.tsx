'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';

type Admin = {
  clientId: string; requiredGroup: string; adminGroup: string; redirectUri: string;
  revision: number; override: boolean; managed: boolean; canManage: boolean;
};
type Settings = { enabled: false } | ({ enabled: true; issuer: string } & Partial<Admin>);
const endpoint = '/api/v1/profile/provider';
const text = 'text-slate-600 dark:text-slate-400';
const input = 'mt-1 w-full rounded-md border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-600';
const button = 'rounded-md border border-slate-300 px-3 py-2 font-medium disabled:opacity-50 dark:border-slate-600';
const errors: Record<string, string> = {
  PROVIDER_CHANGED: 'Another administrator changed the provider. Reload your profile before trying again.',
  PROVIDER_KEY_UNAVAILABLE: 'The server needs a private instance secret to save the provider settings.',
  FRESH_SIGN_IN_REQUIRED: 'Your sign-in is older than ten minutes. Sign in again to edit the provider.',
  NEW_CLIENT_SECRET_REQUIRED: 'Enter the matching secret for the new client ID.',
  INVALID_PROVIDER_SETTINGS: 'Check the client ID, secret and group names for invalid or missing values.',
};

export function ProviderSettings({ admin }: { admin: boolean }) {
  const [settings, setSettings] = useState<Settings>();
  const [mode, setMode] = useState<'view' | 'edit' | 'reset'>('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const headers = useRef<Record<string, string>>({});
  const secret = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    headers.current = uiAuthHeaders();
    const result = new URLSearchParams(window.location.search).get('provider');
    if (result === 'saved') setNotice('Provider settings verified and saved.');
    if (result === 'failed') setError('Verification failed. The active sign-in settings are unchanged.');
    const clear = () => {
      if (secret.current) secret.current.value = '';
      setMode('view');
    };
    window.addEventListener('pagehide', clear);
    void fetch(endpoint, { headers: headers.current, redirect: 'error', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: Settings = await response.json();
        if (!controller.signal.aborted) setSettings(data);
      }).catch(() => {
        if (!controller.signal.aborted) setError('Unable to load the identity provider. Reload your profile to try again.');
      });
    return () => {
      controller.abort();
      window.removeEventListener('pagehide', clear);
    };
  }, []);

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !settings?.enabled || !settings.canManage || mode === 'view') return;
    const data = new FormData(event.currentTarget);
    const value = secret.current?.value;
    if (secret.current) secret.current.value = '';
    const auth = uiAuthHeaders();
    if (auth.Authorization || !auth['X-PCP-CSRF'] || auth['X-PCP-CSRF'] !== headers.current['X-PCP-CSRF']) {
      setError('Your sign-in changed. Reload your profile to edit the current account.');
      return;
    }
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const next = mode === 'reset' ? { reset: true } : {
        clientId: data.get('clientId'), requiredGroup: data.get('requiredGroup'), adminGroup: data.get('adminGroup'),
        clientSecret: value || undefined,
      };
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...next, revision: settings.revision }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(errors[result.code] || 'Unable to verify the provider. Check the connection and sign in again.');
        return;
      }
      const url = new URL(result.url);
      if (url.protocol !== 'https:' && url.origin !== new URL(settings.issuer).origin) throw new Error();
      window.location.assign(url.href);
    } catch {
      setError('Unable to reach the identity provider. The active sign-in settings are unchanged.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-3 rounded-xl border border-slate-200 p-4 text-sm dark:border-slate-700" aria-labelledby="provider-title">
    <h3 className="font-semibold" id="provider-title">Identity provider (OIDC)</h3>
    {!settings && !error && <p role="status">Loading provider…</p>}
    {settings && !settings.enabled && <p>Provider sign-in is unavailable on this server.</p>}
    {settings?.enabled && <>
      <p className="break-all">Casdoor · {settings.issuer}</p>
      {admin && settings.clientId && <>
        <p className={text}>The deployment controls the issuer and callback URL. Changes take effect after you sign in with the new settings as this administrator.</p>
        <dl className="grid min-w-0 gap-2 break-all sm:grid-cols-2">
          <div><dt className={text}>Client ID</dt><dd>{settings.clientId}</dd></div>
          <div><dt className={text}>Callback URL</dt><dd>{settings.redirectUri}</dd></div>
          <div><dt className={text}>Required group</dt><dd>{settings.requiredGroup}</dd></div>
          <div><dt className={text}>Administrator group</dt><dd>{settings.adminGroup}</dd></div>
        </dl>
        {settings.managed ? <p className={text}>This server is using deployment settings. Editing is disabled.</p>
          : !settings.canManage ? <p><a href="/auth/login?next=/profile" className="underline">Sign in again</a> to edit the provider within ten minutes.</p>
          : mode === 'view' ? <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setMode('edit')} className={button}>Edit provider</button>
            {settings.override && <button type="button" onClick={() => setMode('reset')} className={button}>Restore deployment settings</button>}
          </div> : <form className="space-y-3" onSubmit={verify} autoComplete="off">
            {mode === 'edit' ? <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label>Client ID<input name="clientId" className={input} defaultValue={settings.clientId} maxLength={300} required /></label>
              <label>Client secret<input className={input} type="password" ref={secret} autoComplete="new-password" maxLength={2048} placeholder="Leave blank to keep current" /></label>
              <label>Required group<input name="requiredGroup" className={input} defaultValue={settings.requiredGroup} maxLength={300} required /></label>
              <label>Administrator group<input name="adminGroup" className={input} defaultValue={settings.adminGroup} maxLength={300} required /></label>
            </div> : <p>Verify the deployment’s original client and groups to remove this override.</p>}
            <p className="text-amber-800 dark:text-amber-300">Changing either group signs out all other browsers. Changing groups or the client ID revokes all recovery tokens.</p>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy} className="rounded-md bg-sky-700 px-3 py-2 font-medium text-white disabled:opacity-50">{busy ? 'Connecting…' : 'Verify and save'}</button>
              <button type="button" className={button} disabled={busy} onClick={() => setMode('view')}>Cancel</button>
            </div>
          </form>}
      </>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="text-red-700 dark:text-red-300" role="alert">{error}</p>}
    {error === errors.FRESH_SIGN_IN_REQUIRED && <a className="underline" href="/auth/login?next=/profile">Sign in again</a>}
  </section>;
}
