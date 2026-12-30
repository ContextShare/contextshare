'use client';

import { ChatGPTImportSettings } from '@/components/chatgpt-import-settings';
import { NotificationSettingsPanel } from '@/components/notification-settings';
import { SmtpSettingsPanel } from '@/components/notifications/smtp-settings';
import { ComponentSettingsPanel } from '@/components/component-settings';

import { AdminAccess } from '@/components/admin-access';
import { AdminSettings } from '@/components/admin-settings';
import { group, muted, SettingRow, sub } from '@/components/setting-row';
import Link from 'next/link';
import { PluginInstances } from '@/components/plugin-instances';
import { ProjectSettings } from '@/components/projects/project-settings';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, KeyRound } from 'lucide-react';
import { ThemeToggle } from '@/components/theme-toggle';
import { SiteNav } from '@/components/site-nav';
import { DiagnosticsPanel } from '@/components/diagnostics-panel';
import { readJsonResponse } from '@/lib/http';
import { diagnosticMessage, errorCause } from '@/lib/logging';
import { type SignedInUser, csrfCookie, BREAK_GLASS_STORAGE_KEY, breakGlassToken, fetchSignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import { SettingsLayout } from '@/components/settings-navigation';
import { ScopedTokenManager } from '@/components/dashboard/scoped-token-manager';

const card = 'min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900';
const action = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';

export default function SettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<SignedInUser | null>(null);
  useEffect(() => {
    let current = true;
    let csrf = csrfCookie();
    let recovery = breakGlassToken();
    let generation = 0;
    function load() {
      const pending = ++generation;
      fetchSignedInUser().then(result => {
        if (!current || pending !== generation) return;
        if (result) setUser(result);
        else router.replace('/login?next=' + encodeURIComponent('/settings' + window.location.search + window.location.hash));
      });
    }
    function changed() {
      if (csrf === csrfCookie() && recovery === breakGlassToken()) {
        if (!document.hidden) load();
        return;
      }
      csrf = csrfCookie();
      recovery = breakGlassToken();
      setUser(null);
      load();
    }
    load();
    document.addEventListener('visibilitychange',changed);
    window.addEventListener('pageshow',changed);
    window.addEventListener('focus',changed);
    window.addEventListener('storage',changed);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange',changed);
      window.removeEventListener('pageshow',changed);
      window.removeEventListener('focus',changed);
      window.removeEventListener('storage',changed);
    };
  }, [router]);

  const personal = user?.method === 'oidc';
  return (
    <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
      <SiteNav />
      {!user ? <p className="mx-auto max-w-7xl px-6 py-8 text-sm" role="status">Loading settings…</p> :
        <SettingsLayout key={user.user_id} personal={personal} admin={user.is_admin} recovery={user.method==='recovery'}>
          {(page, component) => {
            if (component || page === 'components') return <ComponentSettingsPanel selected={component} />;
            if (page === 'projects') return <ProjectSettings user={user} />;
            if (page === 'diagnostics') return <DiagnosticsPanel key={user.method + '-' + user.is_admin} user={user} />;
            if (user.is_admin && user.method!=='recovery' && page === 'access') return <AdminAccess />;
            if (user.is_admin && user.method!=='recovery' && page === 'smtp') return <SmtpSettingsPanel />;
            if (user.is_admin && ['deployment','site-colors','refresh'].includes(page)) {
              return <AdminSettings page={page} readOnly={user.method==='recovery'} />;
            }
            if (user.is_admin && user.method==='break_glass' && page === 'admin-token') return <RecoverySettings />;
            if (personal) {
              if (page === 'notifications') return <NotificationSettingsPanel />;
              if (page === 'chatgpt-import') return <ChatGPTImportSettings />;
              if (page === 'installed-plugins') return <PluginInstances />;
              if (page === 'credentials') return <CredentialsSettings allowGlobal={user.is_admin} />;
            }
            return <>
              {user.method==='recovery' && <p className={muted+' mb-4'}>
                This recovery session lasts one hour. Sign in with your identity provider to manage credentials or change access.
              </p>}
              <GeneralSettings />
            </>;
          }}
        </SettingsLayout>}
    </main>
  );
}

const widths = [
  {key:'pcp_sidebar_w',label:'Session sidebar',min:220,max:620,initial:320},
  {key:'pcp_projects_detail_w',label:'Task details',min:320,max:720,initial:480},
];

function GeneralSettings() {
  const [status, setStatus] = useState('');
  const [values,setValues] = useState<Record<string,number>>({});
  useEffect(()=>{
    try {
      setValues(Object.fromEntries(widths.map(w=>{
        const saved = Number(localStorage.getItem(w.key));
        return [w.key,saved>=w.min && saved<=w.max?saved:w.initial];
      })));
    } catch {setStatus('Browser storage is unavailable.');}
  },[]);
  return <section aria-labelledby="general-heading">
    <h1 id="general-heading" className="text-xl font-semibold">General</h1>
    <p className={muted}>Preferences for this browser</p>
    <h2 className={sub}>Display</h2>
    <div className={group}>
      <SettingRow label="Appearance" help="Choose light, dark or match the system. Site colors are shared by everyone.">
        <ThemeToggle />
      </SettingRow>
      {widths.map(w=><SettingRow key={w.key} label={w.label} help={'Width in pixels when opening this panel on desktop. The default is '+w.initial+' pixels. You can also drag the panel edge.'}>
        <span className="flex items-center gap-3">
          <input type="range" min={w.min} max={w.max} aria-label={w.label} value={values[w.key]??w.initial} onChange={e=>{
            const value = Number(e.target.value);
            try {
              localStorage.setItem(w.key,String(value));
              setValues(old=>({...old,[w.key]:value}));
            } catch { setStatus('Could not save this browser preference.'); }
          }}/>
          <span className="text-sm tabular-nums">{values[w.key]??w.initial} px</span>
        </span>
      </SettingRow>)}
    </div>
    <h2 className={sub}>Confirmation</h2>
    <div className={group}>
      <SettingRow label="Moving tasks" help="Restore the confirmation before moving a task if you previously dismissed it.">
        <button type="button" className="py-2 text-primary-700 dark:text-primary-300" onClick={()=>{
          try { localStorage.removeItem('pcp_move_task_warn_off'); setStatus('Move-task warning re-enabled.'); }
          catch {setStatus('Could not restore the warning in this browser.');}
        }}>Re-enable move-task warning</button>
      </SettingRow>
    </div>
    <p role="status" className={muted}>{status}</p>
  </section>;
}

function CredentialsSettings({ allowGlobal }: { allowGlobal: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <section aria-labelledby="credentials-heading" className={card}>
    <h1 id="credentials-heading" className="text-xl font-semibold">Integration credentials</h1>
    <p className="max-w-prose text-sm leading-6 text-slate-600 dark:text-slate-300">
      Create or revoke tokens for integrations that need access to specific sessions or folders.
      To pair a plugin with this account, use <a href="#installed-plugins" className="font-medium underline">Connections</a>.
    </p>
    <button ref={button} className={action} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <KeyRound size={16} aria-hidden /> Manage scoped tokens
    </button>
    {open && <ScopedTokenManager allowGlobal={allowGlobal} onClose={() => {
      setOpen(false);
      button.current?.focus();
    }} />}
  </section>;
}

// Recovery credentials are only available to a break-glass login. Leaving the
// panel clears the plaintext form fields and its confirmation state.
function RecoverySettings() {
  const [newToken, setNewToken] = useState('');
  const [confirmToken, setConfirmToken] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function updateToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = newToken.trim();
    if (candidate.length < 32) {
      setError('Unable to update admin token: admin settings / custom token validation - token must be at least 32 characters');
      return;
    }
    if (candidate !== confirmToken.trim()) {
      setError('Unable to update admin token: admin settings / custom token confirmation - token fields do not match');
      return;
    }

    setLoading(true);
    setError('');
    setStatus('');
    try {
      const response = await fetch('/api/v1/auth/token', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...uiAuthHeaders(),
        },
        body: JSON.stringify({ new_token: candidate }),
      });
      const data = await readJsonResponse(response, {
        consequence: 'Unable to update admin token',
        moduleProcess: 'admin settings / custom token update request',
        fallbackCause: 'admin token endpoint did not return JSON',
      });

      if (!response.ok || data.error) {
        setError(data.error || 'Unable to update admin token: admin settings / custom token update request - token was not accepted');
        return;
      }

      // Only a browser that is itself using the break-glass token switches to
      // the new value; Casdoor sessions are unaffected.
      const usingBreakGlass = Boolean(breakGlassToken());
      if (usingBreakGlass) localStorage.setItem(BREAK_GLASS_STORAGE_KEY, candidate);
      setNewToken('');
      setConfirmToken('');
      setStatus(usingBreakGlass
        ? 'Break-glass admin token updated. This browser now uses the new token.'
        : 'Break-glass admin token updated. It only works while PCP_BREAK_GLASS_ADMIN_LOGIN=1.');
    } catch (err) {
      setError(diagnosticMessage({
        consequence: 'Unable to update admin token',
        moduleProcess: 'admin settings / custom token update request',
        cause: `browser could not reach /api/v1/auth/token or parse its response; ${errorCause(err)}`,
      }));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900" onSubmit={updateToken}>
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-md bg-slate-950 p-3 text-white dark:bg-sky-400 dark:text-slate-950">
          <KeyRound size={22} />
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Settings</p>
          <h1 className="text-xl font-semibold text-slate-950 dark:text-white">Admin token</h1>
        </div>
      </div>

      <p className="mb-4 text-sm leading-6 text-slate-600 dark:text-slate-300">
        Set a custom admin token after logging in with a valid token. Store it securely. PCP keeps only a salted hash.
      </p>

      {status && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          <Check size={16} />
          <span>{status}</span>
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}

      <label className="mb-3 block">
        <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">New admin token</span>
        <input
          className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:ring-sky-950"
          value={newToken}
          onChange={(event) => setNewToken(event.target.value)}
          placeholder="32+ characters"
          type="password"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Confirm admin token</span>
        <input
          className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:ring-sky-950"
          value={confirmToken}
          onChange={(event) => setConfirmToken(event.target.value)}
          placeholder="Repeat token"
          type="password"
        />
      </label>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          className="rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:-translate-y-0.5 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300"
          disabled={loading}
          type="submit"
        >
          {loading ? 'Saving...' : 'Update token'}
        </button>
        <Link className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800" href="/dashboard">
          <ArrowLeft size={16} /> Dashboard
        </Link>
      </div>
    </form>
  );
}
