'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { DEFAULT_EXPIRATION, EXPIRATION_CHOICES } from '@/lib/token-expiration';
import { ScopedTokenManager } from './dashboard/scoped-token-manager';
import { SettingHelp } from './setting-row';

type Credential = {
  id: string; name: string; kind: 'channel' | 'ingress' | 'broker'; status: 'active' | 'expired' | 'revoked';
  principal_prefixes: string[]; expires_at: string | null; last_used_at: string | null;
};
type Identity = { principal: string; user_id: string; display_name: string; linked_at: string; revision: string };

const group = 'rounded-2xl border border-slate-200 bg-white text-sm dark:border-slate-800 dark:bg-slate-900';
const row = 'flex flex-wrap items-center justify-between gap-3 p-4';
const heading = 'relative flex items-center gap-2 text-base font-semibold';
const note = 'mt-1 text-sm text-slate-600 dark:text-slate-400';
const button = 'min-h-10 rounded-xl bg-slate-100 px-3 py-2 font-medium text-primary-700 disabled:opacity-50 dark:bg-slate-800 dark:text-primary-300';
const danger = 'min-h-10 rounded-xl bg-red-50 px-3 py-2 font-medium text-red-700 disabled:opacity-50 dark:bg-red-950 dark:text-red-200';
const input = 'mt-1 block min-h-10 w-full rounded-lg border border-slate-300 bg-transparent px-3 dark:border-slate-600 dark:bg-slate-900';

function useAdminList<T>(endpoint: string, key: string) {
  const [items, setItems] = useState<T[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    fetch(endpoint, { headers: uiAuthHeaders(), cache: 'no-store', signal: controller.signal, redirect: 'error' })
      .then(async response => {
        if (!response.ok) throw new Error();
        const values = (await response.json())[key];
        if (!Array.isArray(values)) throw new Error();
        if (!controller.signal.aborted) setItems(values);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setItems([]);
        setError('Could not load this list. Check your admin access and try again.');
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [endpoint, key, refresh]);

  async function change(method: 'POST' | 'DELETE', body: object, success?: (result: { token?: string }) => void) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method, headers: { ...uiAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
      });
      if (response.ok) success?.(await response.json());
      else setError(response.status === 409 ? 'The identity changed. Review the updated list before unlinking.' :
        'Could not apply this change. Check your permissions and input.');
    } catch {
      setError('Unable to confirm this change. Check the list before trying again.');
    } finally {
      setRefresh(n => n + 1);
    }
  }
  const status = error ? <p role="alert" className="px-4 pb-4 text-red-700 dark:text-red-300">{error}
    <button type="button" disabled={busy} className="ml-2 underline" onClick={() => { setError(''); setRefresh(n => n + 1); }}>Refresh</button>
  </p> : busy ? <p role="status" className="px-4 pb-4">Updating…</p> : null;
  return { items, busy, change, status };
}

function ServiceCredentials() {
  const { items, change, busy, status } = useAdminList<Credential>('/api/v1/service-credentials', 'credentials');
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState('');
  const [validation, setValidation] = useState('');
  const [confirm, setConfirm] = useState('');
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name')).trim();
    const prefixes = [...new Set(String(form.get('prefixes')).trim().split(/[,\s]+/))];
    if (!name || prefixes.length > 20 || prefixes.some(p => !/^[a-z][a-z0-9_-]{0,63}:$/.test(p) || p === 'astrbot:')) {
      setValidation('Enter a name and 1–20 lowercase prefixes ending in a colon. The astrbot: prefix is reserved for ingress.');
      return;
    }
    setValidation('');
    void change('POST', { name, principal_prefixes: prefixes, expires_in: form.get('expiry') }, data => {
      setCreating(false);
      setSecret(data.token ?? '');
    });
  }

  return <section className={group} aria-labelledby="admin-services">
    <div className={row}>
      <div className="min-w-0 flex-1 basis-60">
        <div className={heading}><h2 id="admin-services">Service credentials</h2>
          <SettingHelp label="Service credentials" help="A channel credential can act for any sender under its allowed prefixes. Create ingress and broker credentials through the operator CLI." />
        </div>
        <p className={note}>Grant a trusted messaging channel access to the service API.</p>
      </div>
      {!creating && !secret && <button type="button" className={button} disabled={busy} onClick={() => { setConfirm(''); setCreating(true); }}>New credential</button>}
    </div>
    {creating && <form onSubmit={create} className="space-y-3 px-4 pb-4">
      <label className="block">Credential name<input className={input} name="name" required maxLength={100} autoComplete="off" /></label>
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
        <label>Allowed prefixes<input className={input} name="prefixes" required placeholder="telegram:, discord:" autoComplete="off" /></label>
        <label>Expires in<select className={input} name="expiry" defaultValue={DEFAULT_EXPIRATION}>
          {EXPIRATION_CHOICES.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
      </div>
      <p className={note}>Only include channels you trust to identify senders. Separate prefixes with commas.</p>
      {validation && <p role="alert">{validation}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} type="submit">Create channel credential</button>
        <button type="button" disabled={busy} onClick={() => { setCreating(false); setValidation(''); }}>Cancel</button>
      </div>
    </form>}
    {secret && <div className="space-y-2 px-4 pb-4">
      <p role="status">Copy this credential now. You can only see it once.</p>
      <input readOnly aria-label="New channel credential" className={input + ' font-mono'} value={secret} onFocus={event => event.currentTarget.select()} autoComplete="off" spellCheck={false} />
      <button type="button" className={button} onClick={() => setSecret('')}>Done</button>
    </div>}
    {status}
    {!status && !items.length && <p className="px-4 pb-4">No service credentials.</p>}
    <ul className="max-h-96 overflow-y-auto">
      {items.map(item => <li key={item.id} className={row + ' border-t border-slate-200 dark:border-slate-800'}>
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium">{item.name} · {item.kind} · {item.status}</p>
          <p className={note}>{item.principal_prefixes.join(', ') || 'No sender prefixes'} · {item.expires_at ? 'Expires ' + new Date(item.expires_at).toLocaleString() : 'No expiration'}</p>
          <p className={note}>{item.last_used_at ? 'Last used ' + new Date(item.last_used_at).toLocaleString() : 'Never used'} · {item.id}</p>
        </div>
        {item.status === 'active' && !secret && !creating && (confirm === item.id ?
          <div className="w-full space-y-2">
            <p>Revoke {item.name}? Services using this credential will immediately lose access.</p>
            <button type="button" className={danger} disabled={busy} onClick={() => { setConfirm(''); void change('DELETE', { id: item.id }); }}>Confirm revocation</button>
            <button className="ml-3" type="button" onClick={() => setConfirm('')}>Cancel</button>
          </div> :
          <button type="button" className={danger} disabled={busy} onClick={() => setConfirm(item.id)}>Revoke</button>)}
      </li>)}
    </ul>
  </section>;
}

function LinkedIdentities() {
  const { items, change, busy, status } = useAdminList<Identity>('/api/v1/identities', 'identities');
  const [confirm, setConfirm] = useState<Identity | null>(null);
  return <section className={group} aria-labelledby="admin-identities">
    <div className="p-4">
      <div className={heading}><h2 id="admin-identities">Linked identities</h2>
        <SettingHelp label="Linked identities" help="A link identifies the PCP account behind a sender on a messaging platform. Unlinking preserves the owners of existing sessions." />
      </div>
      <p className={note}>Review which external senders can act as PCP users.</p>
    </div>
    {status}
    {!status && !items.length && <p className="px-4 pb-4">No linked identities.</p>}
    <ul className="max-h-96 overflow-y-auto">
      {items.map(item => <li key={item.principal} className={row + ' border-t border-slate-200 dark:border-slate-800'}>
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium">{item.principal} · {item.display_name}</p>
          <p className={note}>{item.user_id} · Linked {new Date(item.linked_at).toLocaleString()}</p>
        </div>
        {confirm === item ? <div className="w-full space-y-2">
          <p>Unlink {item.principal} from {item.display_name}? Existing sessions keep their owner.</p>
          <button type="button" className={danger} disabled={busy} onClick={() => {
            setConfirm(null);
            void change('DELETE', { principal: item.principal, expected_user_id: item.user_id, expected_revision: item.revision });
          }}>Confirm unlink</button>
          <button type="button" className="ml-3" onClick={() => setConfirm(null)}>Cancel</button>
        </div> : <button type="button" className={danger} disabled={busy} onClick={() => setConfirm(item)}>Unlink</button>}
      </li>)}
    </ul>
  </section>;
}

export function AdminAccess() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <div className="space-y-5 [overflow-wrap:anywhere]">
    <h1 className="text-xl font-semibold">Site access</h1>
    <section className={group + ' ' + row} aria-labelledby="admin-global">
      <div className="min-w-0 flex-1 basis-60">
        <div className={heading}><h2 id="admin-global">Global tokens</h2>
          <SettingHelp label="Global tokens" help="Global permissions apply across the site. Choose a folder or session when an integration only needs limited access." />
        </div>
        <p className={note}>Create and revoke integration tokens across all users.</p>
      </div>
      <button type="button" className={button} ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>Manage tokens</button>
      {open && <ScopedTokenManager allowGlobal onClose={() => { setOpen(false); trigger.current?.focus(); }} />}
    </section>
    <ServiceCredentials />
    <LinkedIdentities />
  </div>;
}
