'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2, Globe2 } from 'lucide-react';
import { control, link, primary, quiet } from '@cdk/styles';
import { FormPageFrame } from '@/components/page-frame';
import { FormHeading, formCard } from '@/components/form-card';
import { webClients } from '@/components/connections/web-plugins';
import { browserSession, uiAuthHeaders, watchSignedInUser, type SignedInUser } from '@/lib/client-auth';
import { sendPrivateJson } from '@/lib/client-request';
import type { WebPluginProvider } from '@/lib/web-plugins-contract';

const connections = '/settings#installed-plugins';
const verification = '/settings/web-plugins';
const validRequest = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const messages: Record<string, string> = {
  INVALID_CODE: 'That code did not match. Check Sync in the requesting browser.',
  PAIR_NOT_FOUND: 'This request has ended. Check Connections or choose Bind again.',
  PAIR_EXPIRED: 'The request expired. Choose Bind in the chat to start again.',
  ATTEMPTS_EXCEEDED: 'Too many incorrect codes. Choose Bind in the chat to get a new code.',
  ALREADY_CONFIRMED: 'Already approved. Return to the requesting tab to check Sync.',
};

function Approval({ provider, pairId, user }: { provider: WebPluginProvider; pairId: string; user: SignedInUser }) {
  const client = webClients[provider];
  const [account] = useState(browserSession);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>();
  const userCode = code.replace(/[\s-]/g,'').toUpperCase().match(/.{1,4}/g)?.join('-') || '';
  const valid = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/.test(userCode);
  useEffect(() => {
    const clear = () => { pending.current?.abort(); setCode(''); setBusy(false); };
    window.addEventListener('pagehide', clear);
    return () => { pending.current?.abort(); window.removeEventListener('pagehide', clear); };
  }, []);
  async function approve(event: FormEvent) {
    event.preventDefault();
    if (busy || approved || !valid) return;
    if (!account?.personal || !account.current()) {
      setError('Account changed. Reload this page to confirm the destination.');
      return;
    }
    const request = pending.current = new AbortController();
    setBusy(true);
    setError('');
    try {
      const response = await sendPrivateJson('/api/v1/web-plugins/confirm','POST',
        {pair_id: pairId, provider, user_code: userCode}, uiAuthHeaders(),
        AbortSignal.any([request.signal, AbortSignal.timeout(15000)]));
      const data = await response.json();
      if (request.signal.aborted) return;
      if (!account.current()) throw Error();
      if (!response.ok || data.ok !== true || data.provider !== provider) {
        setError(messages[data.code] || 'Approval failed. Check your sign-in and the code, then retry.');
        return;
      }
      setCode('');
      setApproved(true);
    } catch {
      if (!request.signal.aborted) setError('Approval could not be verified. Check Connections before trying again.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return <div className={formCard + ' w-full text-sm'}>
    <FormHeading icon={approved ? CheckCircle2 : Globe2} label="Web plugin"
      title={approved ? 'Request approved' : 'Connect ' + client.name} />
    {approved ? <p role="status">Return to {client.name} and check Sync to finish connecting.</p> :
      <form className="space-y-4" onSubmit={approve} autoComplete="off">
        <p>Connect to <strong>{user.display_name}</strong> on ContextShare.</p>
        <p>{client.access} Site administrators can read imported conversations.</p>
        <label className="block font-medium">Pairing code
          <input className={control + ' mt-1 block w-full font-mono text-base uppercase tracking-wider'} value={code}
            onChange={event => { setCode(event.target.value); setError(''); }} placeholder="ABCD-1234-EF56"
            maxLength={16} required autoComplete="off" spellCheck={false} autoCapitalize="characters"
            disabled={busy} aria-describedby="code-guide" />
        </label>
        <p id="code-guide" className={quiet}>Only use the code from Sync in your own {client.name} tab. Never enter a password or account token.</p>
        {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
        <button type="submit" className={primary + ' w-full'} disabled={busy || !valid}>{busy ? 'Approving…' : 'Approve import'}</button>
      </form>}
    <a className={link + ' mt-4 inline-block'} href={connections}>{approved ? 'View connections' : 'Cancel'}</a>
  </div>;
}

function WebPluginRequest() {
  const params = useSearchParams();
  const router = useRouter();
  const [user, setUser] = useState<SignedInUser | null>(null);
  const pairId = params.get('pair_id') || '';
  const valid = validRequest.test(pairId) && params.toString() === 'pair_id=' + pairId;
  useEffect(() => {
    if (valid) return watchSignedInUser(setUser, {revalidate: true, onAnonymous: () =>
      router.replace('/login?next=' + encodeURIComponent(verification + '?pair_id=' + pairId))});
  }, [router, pairId, valid]);
  if (!valid) return <p role="alert">Start a new request with Bind in your chat. <a className={link} href={connections}>Connections</a></p>;
  if (!user) return <p role="status">Checking sign-in…</p>;
  if (user.method !== 'oidc') return <p role="alert">Sign in with your personal account to connect a browser.</p>;
  return <Approval key={user.user_id + pairId} provider="chatgpt" pairId={pairId} user={user} />;
}

export default function WebPluginPage() {
  return <FormPageFrame loading="Opening web plugin…"><WebPluginRequest /></FormPageFrame>;
}
