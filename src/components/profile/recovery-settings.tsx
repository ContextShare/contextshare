'use client';

import { useEffect, useRef, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { recoveryContribution, SAMPLE_COUNT, type Interaction } from './recovery-entropy';

type Overview = { active: { revision: string; expires_at: string } | null; can_manage: boolean };
type Mode = 'summary' | 'generate' | 'revoke';
const endpoint = '/api/v1/profile/recovery';
const button = 'rounded-md border border-slate-300 px-3 py-2 font-medium disabled:opacity-50 dark:border-slate-600';
const primary = 'rounded-md bg-sky-700 px-3 py-2 font-medium text-white disabled:opacity-50 dark:bg-sky-300 dark:text-slate-950';

function sameBrowser(headers: Record<string, string>) {
  const current = uiAuthHeaders();
  return !current.Authorization && !!headers['X-PCP-CSRF'] && current['X-PCP-CSRF'] === headers['X-PCP-CSRF'];
}

export function RecoverySettings() {
  const session = useRef<Record<string, string>>({});
  const samples = useRef<Interaction[]>([]);
  const [state, setState] = useState<Overview | null>(null);
  const [mode, setMode] = useState<Mode>('summary');
  const [days, setDays] = useState(7);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [token, setToken] = useState('');
  const [attempt, setAttempt] = useState(0);

  function show(next: Mode) {
    setMode(next);
    samples.current = [];
    setCount(0);
    setNotice('');
    setToken('');
    setError('');
  }

  useEffect(() => {
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    session.current = headers;
    setState(null);
    show('summary');
    const clear = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      session.current = {};
      setState(null);
      show('summary');
      setError('This sign-in changed. Refresh to load the current account’s recovery settings.');
    };
    const check = () => { if (!sameBrowser(headers)) clear(); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setAttempt(value => value + 1); };
    const timer = window.setInterval(check, 1000);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', restore);
    window.addEventListener('storage', check);
    document.addEventListener('visibilitychange', check);
    void fetch(endpoint, { headers, cache: 'no-store', redirect: 'error', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: Overview = await response.json();
        if (!controller.signal.aborted && sameBrowser(headers)) setState(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Recovery settings are unavailable. Reload your profile to check your sign-in.');
      });
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('storage', check);
      document.removeEventListener('visibilitychange', check);
      controller.abort();
      session.current = {};
      samples.current = [];
    };
  }, [attempt]);

  useEffect(() => {
    if (!token) return;
    const timer = window.setTimeout(() => {
      setToken('');
      setNotice('The token is now hidden. Replace it if you did not save it.');
    }, 90000);
    return () => window.clearTimeout(timer);
  }, [token]);

  function add(sample: Interaction, trusted: boolean) {
    if (!trusted || busy || samples.current.length >= SAMPLE_COUNT) return;
    samples.current.push(sample);
    setCount(samples.current.length);
  }

  async function submit() {
    if (busy || !state?.can_manage || mode === 'summary') return;
    const headers = session.current;
    setBusy(true);
    setError('');
    try {
      const revision = state.active?.revision ?? null;
      const body = mode === 'generate'
        ? { action: mode, revision, days, contribution: await recoveryContribution(samples.current) }
        : { action: mode, revision };
      if (!sameBrowser(headers) || session.current !== headers) return;
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data: Overview & { token?: string } = await response.json();
      if (!sameBrowser(headers) || session.current !== headers) return;
      if (!response.ok) {
        show('summary');
        if (response.status === 403) setState({ ...state, can_manage: false });
        else {
          setState(null);
          setError(response.status === 409 ? 'Another tab changed the recovery token. Refresh before making changes.'
            : 'The recovery service could not confirm the change. Refresh to review the current token.');
        }
        return;
      }
      setState({ active: data.active, can_manage: data.can_manage });
      show('summary');
      if (data.token) setToken(data.token);
      else setNotice('Recovery token revoked.');
    } catch {
      if (session.current === headers) {
        show('summary');
        setState(null);
        setError('Recovery settings could not confirm the change. Check your secure connection and refresh.');
      }
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby="recovery-settings" className="min-w-0 space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-700 dark:bg-slate-900">
    <h2 id="recovery-settings" className="text-base font-semibold">Recovery token</h2>
    <p className="leading-6 text-slate-600 dark:text-slate-300">Keep a one-time token in a password manager for an outage at your sign-in provider. A <a href="/login?method=recovery" className="underline">recovery sign-in</a> lasts one hour.</p>
    {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>Refresh</button></div>}
    {notice && <p role="status">{notice}</p>}
    {!state && !error && <p role="status">Checking recovery settings…</p>}
    {state && <>
      <p>{state.active ? <>Token expires <time dateTime={state.active.expires_at}>{new Date(state.active.expires_at).toLocaleString()}</time>.</> : 'No active token.'}</p>
      {token ? <div className="space-y-3">
        <p role="status" className="font-medium">Save this token now. It will disappear in 90 seconds.</p>
        <code className="block select-all break-all rounded-md bg-slate-100 p-3 dark:bg-slate-800">{token}</code>
        <button type="button" className={button} onClick={() => setToken('')}>I saved it</button>
      </div> : !state.can_manage ? <p><a href="/auth/login?reauth=1&amp;next=%2Fprofile" className="font-medium text-sky-700 underline dark:text-sky-300">Sign in again</a> to manage your token. Changes require an OIDC sign-in within the last 10 minutes.</p>
        : mode === 'summary' ? <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => show('generate')}>{state.active ? 'Replace token' : 'Generate token'}</button>
          {state.active && <button type="button" className={button} onClick={() => show('revoke')}>Revoke token</button>}
        </div> : <div className="space-y-3">
          {mode === 'generate' ? <>
            {state.active && <p>Generating a replacement immediately invalidates your current token.</p>}
            <label className="flex flex-wrap items-center gap-3">Keep token for
              <select className={button + ' bg-white dark:bg-slate-900'} disabled={busy} value={days} onChange={e => setDays(Number(e.target.value))}>
                {[1, 7, 14, 30].map(value => <option key={value} value={value}>{value} {value === 1 ? 'day' : 'days'}</option>)}
              </select>
            </label>
            <p id="sample-instructions">Move your mouse or finger inside the box. You can also focus it and press Space repeatedly. Movement and timing stay in this browser.</p>
            <button type="button" aria-describedby="sample-instructions" disabled={busy}
              className="block min-h-24 w-full touch-none select-none rounded-lg border border-dashed border-sky-500 bg-sky-50 p-3 dark:bg-sky-950"
              onPointerMove={event => add([event.clientX, event.clientY, event.timeStamp], event.isTrusted)}
              onClick={event => add([event.clientX, event.clientY, event.timeStamp], event.isTrusted)}>
              {count === SAMPLE_COUNT ? 'Ready to create token' : 'Collect movement'}
            </button>
            <progress className="mx-auto block w-full max-w-xs accent-sky-700" value={count} max={SAMPLE_COUNT} aria-label="Interaction samples" />
          </> : <p>Revoking your token disables recovery sign-in until you generate another.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={busy || (mode === 'generate' && count < SAMPLE_COUNT)}
              onClick={() => void submit()}>{busy ? 'Saving…' : mode === 'revoke' ? 'Confirm revocation' : state.active ? 'Confirm replacement' : 'Create token'}</button>
            <button type="button" className={button} disabled={busy} onClick={() => show('summary')}>Cancel</button>
          </div>
        </div>}
    </>}
  </section>;
}
